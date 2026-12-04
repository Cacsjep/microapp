//! Micro Services host: an ACAP that runs scripts in a sandboxed script engine and serves the editor
//! for them. It listens on localhost only; the camera's reverse proxy stands in front of it and
//! lets administrators through.

mod agent;
mod background;
mod bindings;
mod engine_config;
mod files;
mod glib;
mod http;
mod inputs;
mod packages;
mod run;

use http::{json, Answer, Request, Response};
use std::sync::Arc;

pub const APP_NAME: &str = "microservices";
const VERSION: &str = env!("CARGO_PKG_VERSION");
/// Path of the app behind the camera's reverse proxy. The camera forwards the whole path.
const MOUNT: &str = "/local/microservices/";

/// The editor's files and the example scripts, embedded by build.rs.
mod embedded {
    include!(concat!(env!("OUT_DIR"), "/ui.rs"));
}

struct App {
    runner: Arc<run::Runner>,
    packages: Vec<packages::Info>,
    files: Arc<files::Files>,
    inputs: Arc<inputs::Inputs>,
    agent: Arc<agent::Agent>,
    background: Arc<background::Background>,
    dev: bool,
}

/// The script files of a run: the user's, and the shipped libraries in the reserved folder "std",
/// so imports of them work.
fn sources(files: &files::Files) -> Vec<(String, String)> {
    let mut scripts = files.scripts();
    scripts.extend(embedded::STDLIB.iter().map(|(name, text)| (format!("{}/{name}", files::STD), text.to_string())));
    scripts
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let flag = |name: &str| args.iter().any(|a| a == name);
    let value = |name: &str| args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned();
    let addr = value("--addr").unwrap_or_else(|| "127.0.0.1:2719".into());
    let dev = flag("--dev");
    // On the camera the app runs in its own folder, and localdata is the part that survives updates.
    let files_root = value("--files").unwrap_or_else(|| if dev { "build/dev-files".into() } else { "localdata/files".into() });
    let files = Arc::new(files::Files::open(&files_root));
    // The store of the kv package: one file beside the folder of the files, not inside it.
    let kv_file = value("--kv").unwrap_or_else(|| if dev { "build/dev-kv.json".into() } else { "localdata/kv.json".into() });

    // Each package opens its native library now. A missing one only switches that package off.
    let (bound, packages) = packages::load(dev, files.clone(), &kv_file);
    let available: Vec<String> = packages.iter().filter(|p| p.missing.is_none()).map(|p| p.name.to_string()).collect();

    #[cfg(feature = "embed")]
    let source = run::Source::Precompiled(include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/../../build/gen/engine.cwasm")));
    #[cfg(not(feature = "embed"))]
    let engine_file = value("--engine").unwrap_or_else(|| "build/gen/engine.wasm".into());
    #[cfg(not(feature = "embed"))]
    let source = run::Source::File(&engine_file);

    // What the users set in the Inputs panel, beside the folder of the files like the kv store.
    let inputs = Arc::new(inputs::Inputs::open(&value("--inputs").unwrap_or_else(|| if dev { "build/dev-inputs.json".into() } else { "localdata/inputs.json".into() })));
    // The editor's agent: which provider, model and key, and the tunnel to it through the http package.
    let agent = Arc::new(agent::Agent::open(&value("--agent").unwrap_or_else(|| if dev { "build/dev-agent.json".into() } else { "localdata/agent.json".into() }), bound.http.clone()));
    let runner = match run::Runner::new(source, bound, inputs.clone(), available.clone()) {
        Ok(r) => Arc::new(r),
        Err(e) => {
            eprintln!("cannot load the script engine: {e}");
            std::process::exit(1);
        }
    };
    // The list of background scripts lives beside the folder of the files.
    let background = background::Background::start(format!("{}.background", files_root.trim_end_matches(['/', '\\'])), runner.clone(), files.clone(), sources);
    let app = App { runner, packages, files, inputs, agent, background, dev };
    eprintln!("Micro Services {VERSION} listening on {addr}, packages: {}", available.join(", "));
    if let Err(e) = http::serve(&addr, move |request| app.handle(request)) {
        eprintln!("cannot listen on {addr}: {e}");
        std::process::exit(1);
    }
}

fn error(status: u16, text: &str) -> Response {
    Response::json(status, format!("{{\"error\":{}}}", json(text)))
}

fn done(result: Result<(), files::Failure>) -> Response {
    match result {
        Ok(()) => Response::json(200, r#"{"ok":true}"#),
        Err(files::Failure(status, text)) => error(status, &text),
    }
}

impl App {
    fn handle(&self, request: Request) -> Answer {
        let path = match request.path.find(MOUNT) {
            Some(0) => request.path[MOUNT.len()..].to_string(),
            _ => request.path.trim_start_matches('/').to_string(),
        };
        let method = request.method.as_str();
        if method != "GET" && !(if self.dev { local_origin(&request) } else { same_origin(&request) }) {
            return Answer::Full(Response::text(403, "Requests must come from the editor page"));
        }
        let parts: Vec<&str> = path.split('/').collect();
        Answer::Full(match (method, parts.as_slice()) {
            ("GET", ["api", "info"]) => Response::json(200, self.info()),
            ("GET", ["api", "bindings.d.ts"]) => {
                let mut text: String = self.available().map(|p| p.dts.as_str()).collect();
                text.push_str(include_str!("core.d.ts"));
                Response::new(200, "text/plain; charset=utf-8", text)
            }
            ("GET", ["api", "docs.json"]) => {
                let mut docs: Vec<&str> = self.available().map(|p| p.docs).collect();
                // sleep and the timers are not a package; their docs are written by hand beside core.d.ts.
                docs.push(include_str!("core.docs.json"));
                Response::json(200, format!("{{\"packages\":[{}]}}", docs.join(",")))
            }
            ("GET", ["api", "examples"]) => Response::json(200, self.examples()),
            // The shipped libraries, so the editor can show them and check imports of "std/<name>".
            ("GET", ["api", "stdlib"]) => {
                let list: Vec<String> = embedded::STDLIB.iter().map(|(name, text)| format!("{{\"path\":{},\"text\":{}}}", json(&format!("{}/{name}", files::STD)), json(text))).collect();
                Response::json(200, format!("{{\"files\":[{}]}}", list.join(",")))
            }

            // The user's files. The path of a file follows "api/files/".
            ("GET", ["api", "files"]) => {
                let list: Vec<String> = self.files.list().iter().map(|e| format!("{{\"path\":{},\"size\":{},\"modified\":{}}}", json(&e.path), e.size, e.modified)).collect();
                Response::json(200, format!("{{\"files\":[{}]}}", list.join(",")))
            }
            ("GET", ["api", "files", file @ ..]) => match self.files.read(&file.join("/")) {
                Ok(bytes) => Response::new(200, "application/octet-stream", bytes),
                Err(files::Failure(status, text)) => error(status, &text),
            },
            ("PUT", ["api", "files", file @ ..]) => done(self.files.write(&file.join("/"), &request.body)),
            ("DELETE", ["api", "files", file @ ..]) => {
                let result = self.files.delete(&file.join("/"));
                if result.is_ok() {
                    self.background.forget(&file.join("/"));
                    self.inputs.moved(&file.join("/"), None);
                }
                done(result)
            }
            // POST with ?to=<new path> renames or moves.
            ("POST", ["api", "files", file @ ..]) => match request.param("to") {
                Some(to) => {
                    let result = self.files.rename(&file.join("/"), &to);
                    if result.is_ok() {
                        self.background.forget(&file.join("/"));
                        self.inputs.moved(&file.join("/"), Some(to.trim_matches('/')));
                    }
                    done(result)
                }
                None => error(400, "Missing the new name"),
            },

            // The saved inputs of a script (the Inputs panel): GET gives them, PUT replaces them.
            ("GET", ["api", "inputs", file @ ..]) => Response::json(200, format!("{{\"values\":{}}}", self.inputs.get(&file.join("/")))),
            ("PUT", ["api", "inputs", file @ ..]) => {
                let script = file.join("/");
                match std::str::from_utf8(&request.body) {
                    _ if !sources(&self.files).iter().any(|(path, _)| *path == script) || script.starts_with("std/") => error(404, "The file does not exist or is not a script (.js)"),
                    Ok(values) => match self.inputs.set(&script, values) {
                        Ok(()) => Response::json(200, r#"{"ok":true}"#),
                        Err(text) => error(400, &text),
                    },
                    Err(_) => error(400, "The values must be a JSON object"),
                }
            }

            // Background scripts: files that run without the editor.
            // The agent of the editor: its settings (the key never leaves the camera again), the
            // models the provider offers, and the chat, which is passed on to the provider.
            ("GET", ["api", "agent"]) => Response::json(200, self.agent.get()),
            ("PUT", ["api", "agent"]) => match self.agent.set(&String::from_utf8_lossy(&request.body)) {
                Ok(()) => Response::json(200, self.agent.get()),
                Err(text) => error(400, &text),
            },
            ("GET", ["api", "agent", "models"]) => match self.agent.models() {
                Ok(body) => Response::json(200, body),
                Err(text) => error(502, &text),
            },
            ("POST", ["api", "agent", "fetch"]) => match self.agent.fetch(&String::from_utf8_lossy(&request.body)) {
                Ok(body) => Response::json(200, body),
                Err(text) => error(502, &text),
            },
            ("POST", ["api", "agent", "chat"]) => match self.agent.chat(request.body.clone()) {
                Ok(stream) => return Answer::Stream(stream),
                Err(text) => error(400, &text),
            },
            ("GET", ["api", "background"]) => {
                let list: Vec<String> = self
                    .background
                    .list()
                    .iter()
                    .map(|s| {
                        let number = |v: Option<u64>| v.map(|n| n.to_string()).unwrap_or_else(|| "null".into());
                        format!(
                            "{{\"file\":{},\"autostart\":{},\"state\":\"{}\",\"run\":{},\"failures\":{},\"retryIn\":{},\"note\":{}}}",
                            json(&s.file),
                            s.autostart,
                            s.state,
                            number(s.run),
                            s.failures,
                            number(s.retry_in),
                            json(&s.note)
                        )
                    })
                    .collect();
                Response::json(200, format!("{{\"max\":{},\"scripts\":[{}]}}", background::MAX, list.join(",")))
            }
            // POST api/background/<file>?action=start | stop | autostart-on | autostart-off
            ("POST", ["api", "background", file @ ..]) => {
                let file = file.join("/");
                match request.param("action").as_deref() {
                    Some("start") if !sources(&self.files).iter().any(|(path, _)| *path == file) || file.starts_with("std/") => error(404, "The file does not exist or is not a script (.js)"),
                    Some("start") => match self.background.run(&file) {
                        Ok(()) => Response::json(200, r#"{"ok":true}"#),
                        Err(text) => error(409, &text),
                    },
                    Some("stop") => {
                        self.background.stop(&file);
                        Response::json(200, r#"{"ok":true}"#)
                    }
                    Some("autostart-on") if !sources(&self.files).iter().any(|(path, _)| *path == file) || file.starts_with("std/") => error(404, "The file does not exist or is not a script (.js)"),
                    Some(action @ ("autostart-on" | "autostart-off")) => match self.background.autostart(&file, action == "autostart-on") {
                        Ok(()) => Response::json(200, r#"{"ok":true}"#),
                        Err(text) => error(409, &text),
                    },
                    _ => error(400, "Unknown action"),
                }
            }

            // Runs. A run starts from a saved file: POST api/run?file=<path>.
            ("POST", ["api", "run"]) => match request.param("file") {
                None => error(400, "Missing the file to run"),
                Some(_) if self.runner.active().is_some() => error(409, "busy"),
                Some(file) => {
                    let scripts = sources(&self.files);
                    if !scripts.iter().any(|(path, _)| *path == file) || file.starts_with("std/") {
                        error(404, "The file does not exist or is not a script (.js)")
                    } else {
                        match self.runner.start(file, scripts, false) {
                            run::Started::Run(run) => Response::json(200, format!("{{\"id\":{}}}", run.id)),
                            run::Started::Busy => error(409, "busy"),
                            run::Started::Failed => error(500, "The camera could not start the script"),
                        }
                    }
                }
            },
            ("GET", ["api", "runs", id, "events"]) => match id.parse().ok().and_then(|id| self.runner.find(id)) {
                Some(run) => return Answer::Stream(Box::new(move |out| run.stream(out))),
                None => error(404, "No such run"),
            },
            ("POST", ["api", "runs", id, "stop"]) => match id.parse().ok().and_then(|id| self.runner.find(id)) {
                Some(run) => {
                    if run.background {
                        self.background.stop(&run.file);
                    } else {
                        run.stop();
                    }
                    Response::json(200, r#"{"stopping":true}"#)
                }
                None => error(404, "No such run"),
            },
            (_, ["api", ..]) => error(404, "Not found"),
            ("GET", ["ui", rest @ ..]) => file(&rest.join("/")),
            _ => Response::text(404, "Not found"),
        })
    }

    fn available(&self) -> impl Iterator<Item = &packages::Info> {
        self.packages.iter().filter(|p| p.missing.is_none())
    }

    /// The example scripts of the packages this device has. The folder of an example names its
    /// package; "basics" holds examples that need no package.
    fn examples(&self) -> String {
        let list: Vec<String> = embedded::EXAMPLES
            .iter()
            .filter_map(|(path, text)| {
                let (package, name) = path.split_once('/')?;
                // A folder named after a package this device lacks is left out; every other folder
                // ("basics", "std-<name>", ...) is shown.
                let known = !self.packages.iter().any(|p| p.name == package && p.missing.is_some());
                known.then(|| format!("{{\"package\":{},\"name\":{},\"text\":{}}}", json(package), json(name), json(text)))
            })
            .collect();
        format!("{{\"examples\":[{}]}}", list.join(","))
    }

    fn info(&self) -> String {
        let packages: Vec<String> = self
            .packages
            .iter()
            .map(|p| {
                let reason = p.missing.as_deref().map(json).unwrap_or_else(|| "null".into());
                format!("{{\"name\":{},\"version\":{},\"available\":{},\"reason\":{}}}", json(p.name), json(p.version.trim()), p.missing.is_none(), reason)
            })
            .collect();
        // The run that is active right now, so a reloaded page can pick its output up again.
        let active = match self.runner.active() {
            Some(run) => format!("{{\"id\":{},\"file\":{}}}", run.id, json(&run.file)),
            None => "null".into(),
        };
        format!(
            "{{\"name\":\"Micro Services\",\"version\":{},\"engine\":\"QuickJS\",\"memoryBytes\":{},\"scriptMemoryBytes\":{},\"run\":{},\"limits\":{{\"memoryBytes\":{},\"memoryPoolBytes\":{},\"lines\":{},\"outputBytes\":{},\"fileBytes\":{}}},\"packages\":[{}]}}",
            json(VERSION),
            resident_memory().map(|b| b.to_string()).unwrap_or_else(|| "null".into()),
            self.runner.pool_used(),
            active,
            run::MEMORY_LIMIT,
            run::MEMORY_POOL,
            run::MAX_LINES,
            run::MAX_BYTES,
            files::MAX_FILE,
            packages.join(",")
        )
    }
}

/// Memory this process holds right now (resident set), where the system tells: Linux only.
fn resident_memory() -> Option<u64> {
    let status = std::fs::read_to_string("/proc/self/status").ok()?;
    let line = status.lines().find(|l| l.starts_with("VmRSS:"))?;
    let kb: u64 = line.split_whitespace().nth(1)?.parse().ok()?;
    Some(kb * 1024)
}

/// A state-changing request must come from a page of this camera: the Origin header names the
/// host the browser used, which the proxy passes on as X-Forwarded-Host (or Host).
fn same_origin(request: &Request) -> bool {
    let Some(origin) = request.header("Origin") else { return false };
    let host = origin.split_once("://").map(|(_, h)| h).unwrap_or(origin);
    // Behind the proxy only the forwarded host counts; the Host header then names this host itself.
    let named = request.header("X-Forwarded-Host").or(request.header("Host")).unwrap_or("");
    named.split(',').any(|h| h.trim().eq_ignore_ascii_case(host))
}

/// Work on a PC (`--dev`): requests come from the Vite dev server or a command line on this
/// machine. A page of some other site that is open in the browser must not be able to post here.
fn local_origin(request: &Request) -> bool {
    match request.header("Origin") {
        None => true,
        Some(origin) => {
            let host = origin.split_once("://").map(|(_, h)| h).unwrap_or(origin);
            let name = host.rsplit_once(':').map(|(name, _)| name).unwrap_or(host);
            matches!(name, "localhost" | "127.0.0.1" | "[::1]")
        }
    }
}

/// A file of the embedded editor.
fn file(name: &str) -> Response {
    let name = if name.is_empty() { "index.html" } else { name };
    let Some((_, bytes)) = embedded::FILES.iter().find(|(n, _)| *n == name) else {
        return Response::text(404, "Not found");
    };
    let kind = match name.rsplit('.').next().unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "js" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json",
        "svg" => "image/svg+xml",
        "ttf" => "font/ttf",
        "woff2" => "font/woff2",
        "png" => "image/png",
        _ => "application/octet-stream",
    };
    // Embedded gzip-compressed (build.rs); every browser takes that. Vite puts a content hash into
    // the names under assets/, so those can be kept by the browser.
    let mut response = Response::new(200, kind, *bytes);
    response.encoding = Some("gzip");
    response.keep = name.starts_with("assets/");
    response
}

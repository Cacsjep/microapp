//! The agent of the editor: a chat with an AI model that writes and tests scripts.
//!
//! The camera's web server allows the editor page to talk to the camera only (Content-Security-Policy
//! `connect-src 'self'`), so the page cannot reach a provider itself. This module is the tunnel: the
//! page sends the request body in the provider's own format, the host adds the address and the key
//! and passes the answer back as it arrives (Server-Sent Events). The conversation, the tools and
//! the editing all live in the page; the host understands nothing of the content.
//!
//! What is kept (localdata/agent.json on the camera): the chosen provider and, per provider, the
//! model, the API key and, for an OpenAI-compatible server, its address. A key goes in through
//! `set` and is never given out again: `get` only says whether there is one.
//!
//! The tunnel calls nothing but the chosen provider: the three fixed addresses below, or the
//! address the user saved for "compatible". The rules of the http package hold here too (never the
//! camera itself, certificates are checked).

use crate::http::json;
use crate::packages::http::{Handle, Request};
use crate::packages::kv;
use std::collections::BTreeMap;
use std::io::Write as _;
use std::net::TcpStream;
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

const PROVIDERS: [&str; 4] = ["anthropic", "openai", "gemini", "compatible"];
/// The version of the Claude API the page writes its requests for.
const ANTHROPIC_VERSION: &str = "2026-10-21";
const MAX_VALUE: usize = 2000;
/// How much of a provider's error answer is passed on to the page.
const MAX_ERROR: usize = 16 * 1024;

pub struct Agent {
    file: PathBuf,
    /// "provider", and per provider "<name>.model", "<name>.key", "<name>.url".
    values: Mutex<BTreeMap<String, String>>,
    http: Option<Handle>,
}

/// What a request of the tunnel is for.
enum Kind {
    Chat,
    Models,
}

impl Agent {
    /// Reads the file once. Without one, or with one that cannot be understood, nothing is set up.
    pub fn open(file: &str, http: Option<Handle>) -> Agent {
        let file = PathBuf::from(file);
        let values = std::fs::read_to_string(&file)
            .ok()
            .and_then(|text| kv::parse(&text))
            .map(|members| members.into_iter().filter_map(|(key, value)| Some((key, kv::string(&value)?))).collect())
            .unwrap_or_default();
        Agent { file, values: Mutex::new(values), http }
    }

    fn lock(&self) -> MutexGuard<'_, BTreeMap<String, String>> {
        self.values.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The settings as JSON, for the page. Keys are not in it, only whether one is saved.
    pub fn get(&self) -> String {
        let all = self.lock();
        let value = |key: String| all.get(&key).cloned().unwrap_or_default();
        let providers: Vec<String> = PROVIDERS
            .iter()
            .map(|p| format!("{}:{{\"model\":{},\"url\":{},\"hasKey\":{}}}", json(p), json(&value(format!("{p}.model"))), json(&value(format!("{p}.url"))), !value(format!("{p}.key")).is_empty()))
            .collect();
        format!("{{\"available\":{},\"provider\":{},\"providers\":{{{}}}}}", self.http.is_some(), json(&value("provider".into())), providers.join(","))
    }

    /// Saves what the page sends: `{"provider": ..., "model"?: ..., "key"?: ..., "url"?: ...}`. The
    /// provider becomes the chosen one. A member that is left out stays as it is; an empty key
    /// removes the key. The error is a sentence for the user.
    pub fn set(&self, body: &str) -> Result<(), String> {
        let members = kv::parse(body.trim()).ok_or("The settings must be a JSON object")?;
        let text = |name: &str| -> Result<Option<String>, String> {
            match members.get(name) {
                None => Ok(None),
                Some(value) => match kv::string(value) {
                    Some(text) if text.len() <= MAX_VALUE && !text.chars().any(|c| c.is_control()) => Ok(Some(text.trim().to_string())),
                    _ => Err(format!("\"{name}\" must be a short text")),
                },
            }
        };
        let provider = text("provider")?.ok_or("Missing the provider")?;
        if !PROVIDERS.contains(&provider.as_str()) {
            return Err(format!("Unknown provider. Known are: {}", PROVIDERS.join(", ")));
        }
        let (model, key, url) = (text("model")?, text("key")?, text("url")?);
        if let Some(model) = &model {
            // The model becomes a part of the address for one provider: nothing that could change the address.
            if !model.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ':' | '/' | '@')) || model.contains("..") {
                return Err("The name of the model has characters that are not allowed".into());
            }
        }
        if let Some(url) = &url {
            if !url.is_empty() && !(url.starts_with("https://") || url.starts_with("http://")) {
                return Err("The address must start with https:// or http://".into());
            }
        }
        let mut all = self.lock();
        let before = all.clone();
        all.insert("provider".into(), provider.clone());
        for (name, value) in [("model", model), ("key", key), ("url", url)] {
            match value {
                Some(value) if value.is_empty() => {
                    all.remove(&format!("{provider}.{name}"));
                }
                Some(value) => {
                    all.insert(format!("{provider}.{name}"), value);
                }
                None => {}
            }
        }
        self.save(&all).map_err(|e| {
            *all = before;
            format!("The camera could not save the settings: {e}")
        })
    }

    /// The address and the headers of a request to the chosen provider.
    fn target(&self, kind: Kind) -> Result<(String, Vec<(String, String)>), String> {
        let all = self.lock();
        let provider = all.get("provider").cloned().unwrap_or_default();
        let value = |name: &str| all.get(&format!("{provider}.{name}")).cloned().unwrap_or_default();
        let (key, model) = (value("key"), value("model"));
        if provider.is_empty() {
            return Err("No provider is set up yet. Open the settings of the agent".into());
        }
        if key.is_empty() && provider != "compatible" {
            return Err("No API key is saved for this provider. Open the settings of the agent".into());
        }
        let bearer = |key: &str| ("Authorization".to_string(), format!("Bearer {key}"));
        Ok(match (provider.as_str(), kind) {
            ("anthropic", kind) => (
                match kind {
                    Kind::Chat => "https://api.anthropic.com/v1/messages".into(),
                    Kind::Models => "https://api.anthropic.com/v1/models?limit=100".into(),
                },
                vec![("x-api-key".into(), key), ("anthropic-version".into(), ANTHROPIC_VERSION.into())],
            ),
            ("openai", kind) => (
                match kind {
                    Kind::Chat => "https://api.openai.com/v1/chat/completions".into(),
                    Kind::Models => "https://api.openai.com/v1/models".into(),
                },
                vec![bearer(&key)],
            ),
            ("gemini", Kind::Models) => ("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200".into(), vec![("x-goog-api-key".into(), key)]),
            ("gemini", Kind::Chat) => {
                if model.is_empty() {
                    return Err("No model is chosen. Open the settings of the agent".into());
                }
                let model = model.trim_start_matches("models/");
                (format!("https://generativelanguage.googleapis.com/v1beta/models/{model}:streamGenerateContent?alt=sse"), vec![("x-goog-api-key".into(), key)])
            }
            (_, kind) => {
                let base = value("url");
                if base.is_empty() {
                    return Err("No address is saved for the OpenAI-compatible server. Open the settings of the agent".into());
                }
                let base = base.trim_end_matches('/');
                (
                    match kind {
                        Kind::Chat => format!("{base}/chat/completions"),
                        Kind::Models => format!("{base}/models"),
                    },
                    if key.is_empty() { Vec::new() } else { vec![bearer(&key)] },
                )
            }
        })
    }

    fn http(&self) -> Result<Handle, String> {
        self.http.clone().ok_or_else(|| "The camera cannot call other hosts (the http package is not available), so the agent cannot work here".to_string())
    }

    /// The provider's list of models, as its own JSON.
    pub fn models(&self) -> Result<String, String> {
        let http = self.http()?;
        let (url, headers) = self.target(Kind::Models)?;
        let request = Request { method: "GET".into(), url, headers, body: None, timeout: Duration::from_secs(20), insecure: false };
        let answer = http.request(&request, &|| false).map_err(|e| e.message)?;
        let body = String::from_utf8_lossy(&answer.body).into_owned();
        if answer.status != 200 {
            return Err(format!("The provider answered {}: {}", answer.status, clip(&body, 400)));
        }
        Ok(body)
    }

    /// Reads a web page for the agent: `{"url": "https://..."}`. The answer is JSON with the
    /// status, the address that answered, the content type and the body as text. The rules of the
    /// http package hold: never the camera itself, certificates are checked.
    pub fn fetch(&self, body: &str) -> Result<String, String> {
        let http = self.http()?;
        let url = kv::parse(body.trim()).and_then(|members| members.get("url").and_then(|value| kv::string(value))).ok_or("Missing the url")?;
        if !(url.starts_with("https://") || url.starts_with("http://")) || url.len() > MAX_VALUE || url.chars().any(|c| c.is_control() || c == ' ') {
            return Err("The address must start with https:// or http://".into());
        }
        // The model chooses the address, and what it reads goes to the provider: only public hosts,
        // not the devices beside the camera (a router's page, another camera).
        let host = url.split("://").nth(1).unwrap_or("").split(['/', '?', '#']).next().unwrap_or("").rsplit('@').next().unwrap_or("");
        let name = if host.starts_with('[') { host.split(']').next().unwrap_or("").trim_start_matches('[') } else { host.rsplit_once(':').map_or(host, |(name, port)| if port.chars().all(|c| c.is_ascii_digit()) { name } else { host }) };
        let private = match name.parse::<std::net::IpAddr>() {
            Ok(std::net::IpAddr::V4(ip)) => ip.is_private() || ip.is_loopback() || ip.is_link_local() || ip.is_unspecified() || (ip.octets()[0] == 100 && ip.octets()[1] & 0xc0 == 64),
            Ok(std::net::IpAddr::V6(_)) => true,
            Err(_) => !name.contains('.') || [".local", ".lan", ".home", ".internal", ".localhost"].iter().any(|end| name.to_ascii_lowercase().ends_with(end)),
        };
        if private {
            return Err("The agent reads public web pages only, not addresses in the camera's own network".into());
        }
        let headers = vec![("Accept".to_string(), "text/html,text/plain,application/json;q=0.9,*/*;q=0.5".to_string())];
        let request = Request { method: "GET".into(), url, headers, body: None, timeout: Duration::from_secs(30), insecure: false };
        let answer = http.request(&request, &|| false).map_err(|e| e.message)?;
        let content_type = answer.headers.iter().find(|(name, _)| name == "content-type").map(|(_, value)| value.as_str()).unwrap_or("");
        Ok(format!(
            "{{\"status\":{},\"url\":{},\"contentType\":{},\"body\":{}}}",
            answer.status,
            json(&answer.url),
            json(content_type),
            json(&String::from_utf8_lossy(&answer.body))
        ))
    }

    /// Passes a chat request on to the provider. The answer is a stream for the page: first
    /// `event: tunnel` when the provider accepted the request, then the provider's own stream as
    /// it is; or one `event: tunnel-error` with the status and the provider's answer, or with a
    /// message when the provider was not reached.
    pub fn chat(&self, body: Vec<u8>) -> Result<Box<dyn FnOnce(&mut TcpStream) + Send>, String> {
        let http = self.http()?;
        let (url, mut headers) = self.target(Kind::Chat)?;
        headers.push(("Content-Type".into(), "application/json".into()));
        headers.push(("Accept".into(), "text/event-stream".into()));
        let request = Request { method: "POST".into(), url, headers, body: Some(body), timeout: Duration::from_secs(30 * 60), insecure: false };
        Ok(Box::new(move |out: &mut TcpStream| {
            let mut started = false;
            let mut refused: Vec<u8> = Vec::new();
            let result = {
                let mut sink = |status: u32, piece: &[u8]| -> bool {
                    if !(200..300).contains(&status) {
                        // An error answer is collected and sent as one event at the end.
                        if refused.len() < MAX_ERROR {
                            refused.extend_from_slice(piece);
                        }
                        return true;
                    }
                    if !started {
                        started = true;
                        if out.write_all(b"event: tunnel\ndata: {\"status\":200}\n\n").is_err() {
                            return false;
                        }
                    }
                    // A page that is gone ends the transfer: nobody is left to read the answer.
                    out.write_all(piece).is_ok() && out.flush().is_ok()
                };
                http.stream(&request, &|| false, &mut sink)
            };
            let event = match result {
                Ok(status) if (200..300).contains(&status) => return,
                Ok(status) => format!("{{\"status\":{status},\"body\":{}}}", json(&clip(&String::from_utf8_lossy(&refused), MAX_ERROR))),
                Err(e) => format!("{{\"status\":0,\"message\":{}}}", json(&e.message)),
            };
            let _ = out.write_all(format!("\n\nevent: tunnel-error\ndata: {event}\n\n").as_bytes());
        }))
    }

    /// Writes the file: beside the old one first, then moved over it. Only the app's own user may read it.
    fn save(&self, all: &BTreeMap<String, String>) -> std::io::Result<()> {
        let members: Vec<String> = all.iter().map(|(key, value)| format!("{}: {}", json(key), json(value))).collect();
        let text = format!("{{\n{}\n}}\n", members.join(",\n"));
        if let Some(parent) = self.file.parent().filter(|p| !p.as_os_str().is_empty()) {
            std::fs::create_dir_all(parent)?;
        }
        let mut name = self.file.file_name().unwrap_or_default().to_os_string();
        name.push(".part~");
        let temp = self.file.with_file_name(name);
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt as _;
            options.mode(0o600);
        }
        let written = options.open(&temp).and_then(|mut f| {
            f.write_all(text.as_bytes())?;
            f.sync_all()
        });
        written.and_then(|_| std::fs::rename(&temp, &self.file)).inspect_err(|_| {
            let _ = std::fs::remove_file(&temp);
        })
    }
}

/// The start of a text, cut at a character.
fn clip(text: &str, max: usize) -> String {
    if text.len() <= max {
        return text.to_string();
    }
    let mut end = max;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}…", &text[..end])
}

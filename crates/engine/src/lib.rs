//! The script engine: QuickJS (through rquickjs) built as a WASM component. The host creates a
//! fresh instance for every run, so nothing carries over from one run to the next. Its only
//! connections to the camera are the imported binding packages (see wit/ and packages/).
//!
//! A run evaluates one file as an ES module. The host hands over every script file, so `import`
//! between files works without the engine having any file access. After the module body, the
//! engine keeps going while timers (setTimeout, setInterval) or promise jobs are pending.

wit_bindgen::generate!({ path: "../../wit", world: "script-engine", generate_all });

mod packages;

use rquickjs::loader::{ImportAttributes, Loader, Resolver};
use rquickjs::module::Declared;
use rquickjs::promise::PromiseState;
use rquickjs::{CatchResultExt, CaughtError, Context, Ctx, Error, Function, Module, Object, Runtime, Value};
use std::collections::HashMap;
use std::rc::Rc;

struct Engine;
export!(Engine);

/// The script files of a run, by path.
type Files = Rc<HashMap<String, String>>;

impl Guest for Engine {
    fn run(entry: String, files: Vec<SourceFile>, packages: Vec<String>) -> Result<(), ScriptError> {
        let files: Files = Rc::new(files.into_iter().map(|f| (f.path, f.text)).collect());
        let plain = |e: Error| ScriptError { message: format!("Script engine: {e}"), file: None, line: None, column: None };
        let Some(source) = files.get(&entry).cloned() else {
            return Err(ScriptError { message: format!("The file {entry} does not exist"), file: None, line: None, column: None });
        };
        let rt = Runtime::new().map_err(plain)?;
        // Deep recursion ends as a RangeError in the script, not as a stack overflow of the engine.
        rt.set_max_stack_size(256 * 1024);
        rt.set_loader(Imports(files.clone()), Imports(files.clone()));
        // Rejected promises that nothing handles are collected by glue.js (see `rejected` below).
        rt.set_host_promise_rejection_tracker(Some(Box::new(|ctx, promise, reason, handled| {
            if let Ok(note) = ctx.globals().get::<_, Function>("__rejection") {
                let _ = note.call::<_, ()>((promise, reason, handled));
            }
        })));
        let ctx = Context::full(&rt).map_err(plain)?;
        ctx.with(|ctx| {
            let failed = |e: CaughtError<'_>| script_error(e, &files);
            let timers = install(&ctx, &packages).catch(&ctx).map_err(failed)?;
            let done = Module::evaluate(ctx.clone(), entry.as_str(), source).catch(&ctx).map_err(failed)?;
            loop {
                // Promise reactions (then, async functions) run after the code that made them.
                ctx.drain_jobs().map_err(|job| match job.into_value(&ctx) {
                    Ok(v) => failed(caught(v)),
                    Err(e) => plain(e),
                })?;
                // An uncaught error of the module itself, top-level await included.
                if done.state() == PromiseState::Rejected {
                    if let Some(Err(e)) = done.result::<Value>() {
                        return Err(failed(Err::<(), _>(e).catch(&ctx).unwrap_err()));
                    }
                }
                // A promise that was rejected and that nothing handles is an uncaught error too.
                let rejected: Option<Vec<Value>> = timers.rejected.call(()).catch(&ctx).map_err(failed)?;
                if let Some(reason) = rejected.and_then(|r| r.into_iter().next()) {
                    return Err(failed(caught(reason)));
                }
                // Milliseconds until the next timer is due, or -1 when there is none: then the run is over.
                let wait: i32 = timers.next.call(()).catch(&ctx).map_err(failed)?;
                if wait < 0 {
                    return Ok(());
                }
                if wait > 0 {
                    sleep(wait as u32);
                }
                timers.fire.call::<_, ()>(()).catch(&ctx).map_err(failed)?;
            }
        })
    }
}

/// Resolves and loads imports from the files of the run.
struct Imports(Files);

impl Resolver for Imports {
    fn resolve<'js>(&mut self, _ctx: &Ctx<'js>, base: &str, name: &str, _attributes: Option<ImportAttributes<'js>>) -> rquickjs::Result<String> {
        // "./x.js" and "../x.js" are relative to the importing file; anything else is a path from the root.
        let mut parts: Vec<&str> = if name.starts_with("./") || name.starts_with("../") {
            base.split('/').rev().skip(1).collect::<Vec<_>>().into_iter().rev().collect()
        } else {
            Vec::new()
        };
        for part in name.split('/') {
            match part {
                "" | "." => {}
                ".." => {
                    if parts.pop().is_none() {
                        return Err(Error::new_resolving(base, name));
                    }
                }
                part => parts.push(part),
            }
        }
        let path = parts.join("/");
        // The ".js" may be left out, as people often write imports.
        for candidate in [path.clone(), format!("{path}.js")] {
            if self.0.contains_key(&candidate) {
                return Ok(candidate);
            }
        }
        Err(Error::new_resolving(base, name))
    }
}

impl Loader for Imports {
    fn load<'js>(&mut self, ctx: &Ctx<'js>, name: &str, _attributes: Option<ImportAttributes<'js>>) -> rquickjs::Result<Module<'js, Declared>> {
        let source = self.0.get(name).ok_or_else(|| Error::new_loading(name))?;
        Module::declare(ctx.clone(), name, source.as_str())
    }
}

/// The timer queue of glue.js, driven by the loop in `run`.
struct Timers<'js> {
    next: Function<'js>,
    fire: Function<'js>,
    /// Gives one rejected, unhandled promise's reason (in a list), or nothing.
    rejected: Function<'js>,
}

/// Builds the globals a script sees. glue.js makes `log`, `console`, the timers and the helpers
/// in `__lib`; then every package this device has adds its native functions to `__host` and runs
/// its own glue, which makes the package's global object. `__host` and `__lib` are removed at the
/// end, so a script reaches the camera only through the package objects.
fn install<'js>(ctx: &Ctx<'js>, available: &[String]) -> rquickjs::Result<Timers<'js>> {
    let host = Object::new(ctx.clone())?;
    host.set(
        "log",
        Function::new(ctx.clone(), |level: u32, values: Vec<String>| match level {
            0 => crate::host::log::log::debug(&values),
            1 => crate::host::log::log::info(&values),
            2 => crate::host::log::log::warn(&values),
            _ => crate::host::log::log::error(&values),
        })?,
    )?;
    host.set("sleep", Function::new(ctx.clone(), |ms: u32| sleep(ms))?)?;
    // Milliseconds on a clock that never jumps, for the timers: the camera's time of day can be set.
    let started = std::time::Instant::now();
    host.set("now", Function::new(ctx.clone(), move || started.elapsed().as_secs_f64() * 1000.0)?)?;
    // Random bytes for `crypto` (web.js): from the host, never from Math.random.
    host.set("random", Function::new(ctx.clone(), |count: u32| random_bytes(count as usize))?)?;
    // The web globals are compiled when a script first uses one (web.js), from these sources.
    host.set("webCore", include_str!("web_core.js"))?;
    host.set("webUrl", include_str!("web_url.js"))?;
    ctx.globals().set("__host", host.clone())?;
    ctx.eval::<(), _>(include_str!("glue.js"))?;
    ctx.eval::<(), _>(include_str!("web.js"))?;
    for package in packages::ALL {
        if available.iter().any(|name| name == package.name) {
            (package.install)(ctx, &host)?;
            ctx.eval::<(), _>(package.glue)?;
        }
    }
    let lib: Object = ctx.globals().get("__lib")?;
    let timers = Timers { next: lib.get("timersNext")?, fire: lib.get("timersFire")?, rejected: lib.get("rejected")? };
    ctx.eval::<(), _>("delete globalThis.__host; delete globalThis.__lib;")?;
    Ok(timers)
}

/// Up to 256 random bytes from the host's `wasi:random/random`, which the C library of the
/// wasm32-wasip2 target calls for `getentropy`. Empty when the host gave none; web.js then throws.
fn random_bytes(count: usize) -> Vec<u8> {
    extern "C" {
        fn getentropy(buffer: *mut u8, length: usize) -> i32;
    }
    let mut bytes = vec![0u8; count.min(256)];
    // SAFETY: the buffer is ours and as long as the length given.
    if unsafe { getentropy(bytes.as_mut_ptr(), bytes.len()) } != 0 {
        bytes.clear();
    }
    bytes
}

/// A thrown value as a caught error.
fn caught(v: Value<'_>) -> CaughtError<'_> {
    match v.as_object().cloned().and_then(rquickjs::Exception::from_object) {
        Some(x) => CaughtError::Exception(x),
        None => CaughtError::Value(v),
    }
}

fn script_error(e: CaughtError<'_>, files: &Files) -> ScriptError {
    match e {
        CaughtError::Exception(x) => {
            let name: String = x.as_object().get("name").unwrap_or_else(|_| "Error".into());
            let text = x.message().unwrap_or_default();
            let place = x.stack().as_deref().and_then(|stack| position(stack, files));
            let message = if text.is_empty() { name } else { format!("{name}: {text}") };
            match place {
                Some((file, line, column)) => ScriptError { message, file: Some(file), line: Some(line), column: Some(column) },
                None => ScriptError { message, file: None, line: None, column: None },
            }
        }
        CaughtError::Value(v) => ScriptError { message: format!("Uncaught {}", shown(&v)), file: None, line: None, column: None },
        CaughtError::Error(e) => ScriptError { message: e.to_string(), file: None, line: None, column: None },
    }
}

/// A thrown value that is not an Error, as text.
fn shown(v: &Value<'_>) -> String {
    if let Some(s) = v.as_string() {
        return s.to_string().unwrap_or_default();
    }
    v.ctx()
        .json_stringify(v.clone())
        .ok()
        .flatten()
        .and_then(|s| s.to_string().ok())
        .unwrap_or_else(|| "value".into())
}

/// The first place in one of the run's files that a stack trace names:
/// "    at read (lib/util.js:3:14)" gives ("lib/util.js", 3, 14).
fn position(stack: &str, files: &Files) -> Option<(String, u32, u32)> {
    for line in stack.lines() {
        // "... (lib/my file.js:3:14)" or "... lib/my file.js:3:14": line and column are split off the
        // right; what is left ends with the file name. Names may hold spaces and brackets, so the
        // longest file of the run that fits is the one.
        let place = line.trim().trim_end_matches(')');
        let mut parts = place.rsplitn(3, ':');
        let (Some(column), Some(row), Some(head)) = (parts.next(), parts.next(), parts.next()) else { continue };
        let (Ok(column), Ok(row)) = (column.parse::<u32>(), row.parse::<u32>()) else { continue };
        let fits = |file: &&String| {
            head.ends_with(file.as_str()) && (head.len() == file.len() || matches!(head.as_bytes()[head.len() - file.len() - 1], b'(' | b' '))
        };
        if let Some(file) = files.keys().filter(fits).max_by_key(|file| file.len()) {
            return Some((file.clone(), row, column));
        }
    }
    None
}

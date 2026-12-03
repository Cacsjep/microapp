//! Runs scripts. Every run gets a fresh instance of the script engine (a WASM component) with a
//! memory limit and a Stop switch. Its output goes to a list of events that the editor reads as a
//! live stream. A run has no time limit: it ends when the script ends, when Stop is pressed, or
//! when nobody has been reading its output for a while (the editor page was closed).

use crate::bindings;
use crate::http::json;
use crate::packages::Packages;
use std::collections::VecDeque;
use std::io::Write;
use std::net::TcpStream;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use wasmtime::component::{Component, ComponentType, HasSelf, Linker, Lower};
use wasmtime::{Engine, ResourceLimiter, Store, UpdateDeadline};

use bindings::host::log::log as wit_log;

pub const MEMORY_LIMIT: usize = 32 * 1024 * 1024;
/// What all runs together may hold, counted as each run's memory grows (a small script holds
/// under 2 MB). One script may still take its 32 MB; three at once may not, so the host as a whole
/// stays under 100 MB on a camera: measured 79 MB with 57 MB held, ten background scripts running.
pub const MEMORY_POOL: usize = 64 * 1024 * 1024;
/// The host keeps the newest output of a run: at most this many lines and bytes. Older lines are
/// dropped, so a script that runs for days cannot fill the memory.
pub const MAX_LINES: usize = 1000;
pub const MAX_BYTES: usize = 256 * 1024;
/// How often a running script is checked for Stop.
const TICK: Duration = Duration::from_millis(10);
/// A run that nobody reads for this long is stopped: the editor page is gone.
const UNREAD_LIMIT: Duration = Duration::from_secs(15);
/// How often a silent stream sends a comment line, which is how a closed page is noticed.
const PING: Duration = Duration::from_secs(2);

/// One run and its output.
pub struct Run {
    pub id: u64,
    /// The file the run started from.
    pub file: String,
    /// A background run goes on without a reader; an editor run is stopped when nobody reads it.
    pub background: bool,
    /// How the run ended ("finished", "stopped", "error", "memory-limit") and the error message, if any.
    outcome: Mutex<(&'static str, Option<String>)>,
    events: Mutex<Events>,
    changed: Condvar,
    stop: AtomicBool,
    /// Wakes a script that sleeps when Stop comes (see `State::sleep`).
    wake: (Mutex<()>, Condvar),
    /// Streams that read this run right now.
    readers: AtomicUsize,
}

#[derive(Default)]
struct Events {
    /// One JSON object per event, the newest MAX_LINES / MAX_BYTES of them.
    list: VecDeque<String>,
    /// Number of events dropped from the front of `list`.
    dropped: usize,
    bytes: usize,
    done: bool,
}

impl Run {
    fn push(&self, event: String, last: bool) {
        let mut e = self.events.lock().unwrap();
        e.bytes += event.len();
        e.list.push_back(event);
        while e.list.len() > MAX_LINES || (e.bytes > MAX_BYTES && e.list.len() > 1) {
            if let Some(old) = e.list.pop_front() {
                e.bytes -= old.len();
                e.dropped += 1;
            }
        }
        e.done |= last;
        self.changed.notify_all();
    }

    pub fn stop(&self) {
        self.stop.store(true, Ordering::Relaxed);
        // Taken so a sleeper that has just looked at `stop` is already waiting when the wake comes.
        let _waiting = self.wake.0.lock().unwrap();
        self.wake.1.notify_all();
    }

    /// True once the run has been told to stop.
    pub fn stopping(&self) -> bool {
        self.stop.load(Ordering::Relaxed)
    }

    pub fn done(&self) -> bool {
        self.events.lock().unwrap().done
    }

    /// How the run ended; "" while it runs.
    pub fn result(&self) -> &'static str {
        self.outcome.lock().unwrap().0
    }

    /// The message of the error that ended the run, if one did.
    pub fn failure(&self) -> Option<String> {
        self.outcome.lock().unwrap().1.clone()
    }

    /// Writes the events as Server-Sent Events, from the oldest one still kept, until the run has
    /// ended or the reader is gone.
    pub fn stream(&self, out: &mut TcpStream) {
        self.readers.fetch_add(1, Ordering::Relaxed);
        // Position in the whole run, counting dropped events.
        let mut sent = 0;
        loop {
            let (skipped, batch, done) = {
                let mut e = self.events.lock().unwrap();
                while e.dropped + e.list.len() <= sent && !e.done {
                    let (guard, timeout) = self.changed.wait_timeout(e, PING).unwrap();
                    e = guard;
                    if timeout.timed_out() {
                        break;
                    }
                }
                let skipped = e.dropped.saturating_sub(sent);
                let from = sent.max(e.dropped) - e.dropped;
                let batch: Vec<String> = e.list.iter().skip(from).cloned().collect();
                sent = e.dropped + e.list.len();
                (skipped, batch, e.done)
            };
            let mut text = String::new();
            if batch.is_empty() && !done {
                text.push_str(": waiting\n\n"); // a comment line; a failed write shows the reader is gone
            }
            if skipped > 0 {
                text.push_str(&format!("data: {{\"type\":\"skipped\",\"count\":{skipped}}}\n\n"));
            }
            for event in &batch {
                text.push_str("data: ");
                text.push_str(event);
                text.push_str("\n\n");
            }
            // `done` was read together with the batch, so nothing can follow it.
            if out.write_all(text.as_bytes()).and_then(|_| out.flush()).is_err() || done {
                break;
            }
        }
        self.readers.fetch_sub(1, Ordering::Relaxed);
    }
}

/// Why a run ended before the script did.
#[derive(Clone, Copy)]
enum Cut {
    Stopped,
    Memory,
}

/// What the engine instance of one run can reach. The packages implement their WIT interface on it.
pub struct State {
    run: Arc<Run>,
    /// The opened binding packages; a package that is not available on this device is `None`.
    pub packages: Arc<Packages>,
    cut: Option<Cut>,
    /// The memory all runs hold together, and this run's part of it (given back when the state drops).
    pool: Arc<AtomicUsize>,
    held: usize,
    // What a package holds for this run. Dropping the state releases it, however the run ends.
    /// The overlays this run has created; dropping the state removes them from the video.
    pub overlay: crate::packages::overlay::Owned,
    /// The datahub connection, subscriptions and writers of this run; dropping the state releases them.
    pub datahub: crate::packages::datahub::Session,
    /// The event declarations and subscriptions of this run; dropping the state releases them.
    pub event: crate::packages::event::Scope,
    /// The video streams this run has open; dropping the state closes them.
    pub vdo: crate::packages::vdo::Session,
    /// The databases this run has open; dropping the state closes them.
    pub db: crate::packages::db::Session,
}

/// One line or message may not take the whole output budget: longer text is cut.
fn clip(mut text: String) -> String {
    if text.len() > MAX_BYTES / 4 {
        let mut end = MAX_BYTES / 4;
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        text.truncate(end);
        text.push_str(" ... (cut)");
    }
    text
}

fn now_ms() -> u128 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)
}

impl State {
    fn line(&mut self, level: &str, values: Vec<String>) {
        let text = clip(values.join(" "));
        self.run.push(format!("{{\"type\":\"log\",\"level\":\"{level}\",\"time\":{},\"text\":{}}}", now_ms(), json(&text)), false);
    }

    /// True when the run should end now: Stop was pressed, or the editor is gone. A package
    /// function that waits (for an event, a callback) must wait in short steps and return when this
    /// turns true, because a script cannot be interrupted while it is inside a host call.
    #[allow(dead_code)]
    pub fn cancelled(&self) -> bool {
        self.run.stop.load(Ordering::Relaxed)
    }

    /// The run itself, for a package whose native library calls back while it works and must
    /// then see Stop (`Run::stopping`).
    pub fn run(&self) -> Arc<Run> {
        self.run.clone()
    }

    /// Time left until a time limit ends the run. Runs have no time limit, so this is "forever";
    /// it stays for package code that sizes its timeouts with it.
    #[allow(dead_code)]
    pub fn time_left(&self) -> Duration {
        Duration::from_secs(24 * 60 * 60)
    }
}

impl bindings::ScriptEngineImports for State {
    /// `sleep(ms)` of a script, and the wait between timers: in short steps, so Stop works.
    fn sleep(&mut self, ms: u32) {
        // One wait for the whole time; Stop wakes it at once. A sleeping script costs nothing.
        let end = Instant::now() + Duration::from_millis(ms as u64);
        let mut waiting = self.run.wake.0.lock().unwrap();
        while !self.run.stop.load(Ordering::Relaxed) {
            let left = end.saturating_duration_since(Instant::now());
            if left.is_zero() {
                break;
            }
            waiting = self.run.wake.1.wait_timeout(waiting, left).unwrap().0;
        }
    }
}

impl wit_log::Host for State {
    fn debug(&mut self, values: Vec<String>) {
        self.line("debug", values)
    }
    fn info(&mut self, values: Vec<String>) {
        self.line("info", values)
    }
    fn warn(&mut self, values: Vec<String>) {
        self.line("warn", values)
    }
    fn error(&mut self, values: Vec<String>) {
        self.line("error", values)
    }
}

impl Drop for State {
    fn drop(&mut self) {
        self.pool.fetch_sub(self.held, Ordering::SeqCst);
    }
}

impl ResourceLimiter for State {
    fn memory_growing(&mut self, current: usize, desired: usize, _maximum: Option<usize>) -> wasmtime::Result<bool> {
        if desired > MEMORY_LIMIT {
            self.cut = Some(Cut::Memory);
            // An error here ends the run at once, instead of letting the engine go on without memory.
            return Err(wasmtime::Error::msg("memory limit reached"));
        }
        // The pool of all runs: taken first, given back if that went over.
        let more = desired.saturating_sub(current);
        if self.pool.fetch_add(more, Ordering::SeqCst) + more > MEMORY_POOL {
            self.pool.fetch_sub(more, Ordering::SeqCst);
            self.cut = Some(Cut::Memory);
            eprintln!("run {}: the memory of all scripts together is used up ({} MB)", self.run.id, MEMORY_POOL / 1024 / 1024);
            return Err(wasmtime::Error::msg("memory limit of all scripts reached"));
        }
        self.held += more;
        Ok(true)
    }
    fn table_growing(&mut self, _current: usize, _desired: usize, _maximum: Option<usize>) -> wasmtime::Result<bool> {
        Ok(true)
    }
}

#[derive(ComponentType, Lower)]
#[component(record)]
struct Datetime {
    seconds: u64,
    nanoseconds: u32,
}

pub struct Runner {
    engine: Engine,
    component: Component,
    linker: Linker<State>,
    bound: Arc<Packages>,
    /// What the users set in the Inputs panel: a run gets the values of its script.
    inputs: Arc<crate::inputs::Inputs>,
    /// Names of the binding packages this device has.
    packages: Vec<String>,
    /// The runs that are active, and the last finished one of the editor and of each background file,
    /// so their output can still be read.
    runs: Mutex<Vec<Arc<Run>>>,
    next_id: AtomicU64,
    /// Bytes of script memory all runs hold together (see MEMORY_POOL).
    pool: Arc<AtomicUsize>,
}

/// What became of a request to start a run.
pub enum Started {
    Run(Arc<Run>),
    /// The editor's run is still going, or this file runs in the background already, or too many run.
    Busy,
    /// The device could not start it (no thread).
    Failed,
}

pub enum Source<'a> {
    /// The engine compiled for this machine ahead of time (the camera build).
    #[cfg_attr(not(feature = "embed"), allow(dead_code))]
    Precompiled(&'static [u8]),
    /// The engine as a WASM file, compiled now (work on a PC).
    #[cfg_attr(feature = "embed", allow(dead_code))]
    File(&'a str),
}

impl Runner {
    pub fn new(source: Source, bound: Arc<Packages>, inputs: Arc<crate::inputs::Inputs>, packages: Vec<String>) -> Result<Runner, String> {
        let text = |e: wasmtime::Error| format!("{e:?}");
        let engine = Engine::new(&crate::engine_config::engine_config()).map_err(text)?;
        let component = match source {
            // The bytes come from our own build (tools precompile) and are part of this binary.
            Source::Precompiled(bytes) => unsafe { Component::deserialize(&engine, bytes) }.map_err(text)?,
            #[cfg(feature = "jit")]
            Source::File(path) => Component::from_file(&engine, path).map_err(text)?,
            #[cfg(not(feature = "jit"))]
            Source::File(_) => return Err("this build has no compiler".into()),
        };
        let mut linker: Linker<State> = Linker::new(&engine);
        bindings::ScriptEngine::add_to_linker::<State, HasSelf<State>>(&mut linker, |s| s).map_err(text)?;
        // The engine is built against WASI, but gets only a clock and random numbers from it.
        // Everything else it imports (streams, environment, exit) ends the run when called, so the
        // engine has no file, network or process access of its own.
        let started = Instant::now();
        for (name, _) in component.component_type().imports(&engine) {
            if name.starts_with("wasi:clocks/wall-clock@") {
                linker
                    .instance(name)
                    .and_then(|mut i| {
                        i.func_wrap("now", |_, ()| {
                            let d = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
                            Ok((Datetime { seconds: d.as_secs(), nanoseconds: d.subsec_nanos() },))
                        })
                    })
                    .map_err(text)?;
            } else if name.starts_with("wasi:clocks/monotonic-clock@") {
                linker.instance(name).and_then(|mut i| i.func_wrap("now", move |_, ()| Ok((started.elapsed().as_nanos() as u64,)))).map_err(text)?;
            } else if name.starts_with("wasi:random/insecure-seed@") {
                // Seeds the hash maps of the engine's own Rust code.
                linker.instance(name).and_then(|mut i| i.func_wrap("insecure-seed", |_, ()| Ok(((random(), random()),)))).map_err(text)?;
            } else if name.starts_with("wasi:random/random@") {
                linker
                    .instance(name)
                    .and_then(|mut i| {
                        // What `crypto` of a script gets: the operating system's random numbers.
                        i.func_wrap("get-random-u64", |_, ()| {
                            let mut bytes = [0u8; 8];
                            os_random(&mut bytes);
                            Ok((u64::from_le_bytes(bytes),))
                        })?;
                        i.func_wrap("get-random-bytes", |_, (len,): (u64,)| {
                            let mut bytes = vec![0u8; len.min(65536) as usize];
                            os_random(&mut bytes);
                            Ok((bytes,))
                        })
                    })
                    .map_err(text)?;
            }
        }
        linker.define_unknown_imports_as_traps(&component).map_err(text)?;
        Ok(Runner { engine, component, linker, bound, inputs, packages, runs: Mutex::new(Vec::new()), next_id: AtomicU64::new(1), pool: Arc::new(AtomicUsize::new(0)) })
    }

    /// Starts a run of `entry`. `files` are all script files, so the entry can import the others.
    /// The editor has one run at a time; in the background each file runs once, and at most
    /// `background::MAX` files at a time.
    pub fn start(self: &Arc<Self>, entry: String, mut files: Vec<(String, String)>, background: bool) -> Started {
        self.inputs.give(&entry, &mut files);
        let mut runs = self.runs.lock().unwrap();
        let busy = if background {
            runs.iter().any(|r| r.background && !r.done() && r.file == entry) || runs.iter().filter(|r| r.background && !r.done()).count() >= crate::background::MAX
        } else {
            runs.iter().any(|r| !r.background && !r.done())
        };
        if busy {
            return Started::Busy;
        }
        // The finished run this one replaces is let go.
        runs.retain(|r| !r.done() || r.background != background || (background && r.file != entry));
        let run = Arc::new(Run {
            id: self.next_id.fetch_add(1, Ordering::Relaxed),
            file: entry,
            background,
            outcome: Mutex::new(("", None)),
            events: Mutex::default(),
            changed: Condvar::new(),
            stop: AtomicBool::new(false),
            wake: (Mutex::new(()), Condvar::new()),
            readers: AtomicUsize::new(0),
        });
        let (runner, r) = (self.clone(), run.clone());
        // No thread (the device is out of memory or threads): the run does not start, the host goes on.
        if let Err(e) = std::thread::Builder::new().name("run".into()).stack_size(2 * crate::engine_config::WASM_STACK).spawn(move || runner.execute(r, files)) {
            eprintln!("cannot start a run: {e}");
            return Started::Failed;
        }
        runs.push(run.clone());
        Started::Run(run)
    }

    /// A run that is active, or the last one of the editor or of a background file, by its id.
    pub fn find(&self, id: u64) -> Option<Arc<Run>> {
        self.runs.lock().unwrap().iter().find(|r| r.id == id).cloned()
    }

    /// Lets a finished run go (its output is no longer needed).
    pub fn discard(&self, id: u64) {
        self.runs.lock().unwrap().retain(|r| r.id != id || !r.done());
    }

    /// Lets go of every finished background run that is not one of `kept`.
    pub fn keep_background(&self, kept: &[u64]) {
        self.runs.lock().unwrap().retain(|r| !r.background || !r.done() || kept.contains(&r.id));
    }

    /// How many background runs are active.
    pub fn background_count(&self) -> usize {
        self.runs.lock().unwrap().iter().filter(|r| r.background && !r.done()).count()
    }

    /// Bytes of script memory all runs hold together right now (of MEMORY_POOL).
    pub fn pool_used(&self) -> usize {
        self.pool.load(Ordering::Relaxed)
    }

    /// The editor's run, if one is active right now.
    pub fn active(&self) -> Option<Arc<Run>> {
        self.runs.lock().unwrap().iter().find(|r| !r.background && !r.done()).cloned()
    }

    fn execute(&self, run: Arc<Run>, files: Vec<(String, String)>) {
        let started = Instant::now();
        eprintln!("run {}: {} started{}", run.id, run.file, if run.background { " in the background" } else { "" });
        let state = State { run: run.clone(), packages: self.bound.clone(), cut: None, pool: self.pool.clone(), held: 0, overlay: Default::default(), datahub: Default::default(), event: Default::default(), vdo: Default::default(), db: Default::default() };
        let mut store = Store::new(&self.engine, state);
        store.limiter(|s| s);
        // The epoch moves every TICK while a run is active; each move calls back here.
        store.set_epoch_deadline(1);
        store.epoch_deadline_callback(|mut ctx| {
            let s = ctx.data_mut();
            if s.run.stop.load(Ordering::Relaxed) {
                s.cut = Some(Cut::Stopped);
                return Err(wasmtime::Error::msg("stopped"));
            }
            Ok(UpdateDeadline::Continue(1))
        });
        let ticking = Arc::new(AtomicBool::new(true));
        let ticker = {
            let (engine, ticking, run) = (self.engine.clone(), ticking.clone(), run.clone());
            std::thread::Builder::new().name("tick".into()).spawn(move || {
                // Nobody reading for UNREAD_LIMIT means the editor page is gone: stop the run.
                let mut unread_since = Instant::now();
                while ticking.load(Ordering::Relaxed) {
                    std::thread::park_timeout(TICK);
                    engine.increment_epoch();
                    if run.background || run.readers.load(Ordering::Relaxed) > 0 {
                        unread_since = Instant::now();
                    } else if unread_since.elapsed() >= UNREAD_LIMIT && !run.stop.load(Ordering::Relaxed) {
                        eprintln!("run {}: nobody is reading its output, stopping it", run.id);
                        run.stop();
                    }
                }
            })
        };
        // Without its ticker a run could not be stopped, so it does not start.
        let ticker = match ticker {
            Ok(ticker) => ticker,
            Err(e) => {
                eprintln!("run {}: cannot start: {e}", run.id);
                *run.outcome.lock().unwrap() = ("error", Some("The camera could not start the script".into()));
                run.push(format!("{{\"type\":\"error\",\"time\":{},\"message\":\"The camera could not start the script\",\"file\":null,\"line\":null,\"column\":null}}", now_ms()), false);
                run.push(format!("{{\"type\":\"end\",\"time\":{},\"result\":\"error\",\"ms\":0}}", now_ms()), true);
                return;
            }
        };
        let sources: Vec<bindings::SourceFile> = files.into_iter().map(|(path, text)| bindings::SourceFile { path, text }).collect();
        let outcome = bindings::ScriptEngine::instantiate(&mut store, &self.component, &self.linker)
            .and_then(|engine| engine.call_run(&mut store, &run.file, &sources, &self.packages));
        // The run time is taken before the ticker is joined, which can take one more TICK.
        let ms = started.elapsed().as_millis();
        ticking.store(false, Ordering::Relaxed);
        ticker.thread().unpark();
        let _ = ticker.join();

        let failure = |message: &str, file: Option<&str>, line: Option<u32>, column: Option<u32>| {
            let place = |v: Option<u32>| v.map(|n| n.to_string()).unwrap_or_else(|| "null".into());
            format!(
                "{{\"type\":\"error\",\"time\":{},\"message\":{},\"file\":{},\"line\":{},\"column\":{}}}",
                now_ms(),
                json(&clip(message.to_string())),
                file.map(json).unwrap_or_else(|| "null".into()),
                place(line),
                place(column)
            )
        };
        let result = match (outcome, store.data().cut) {
            (_, Some(Cut::Stopped)) => "stopped",
            (_, Some(Cut::Memory)) => "memory-limit",
            (Ok(Ok(())), None) => "finished",
            (Ok(Err(e)), None) => {
                run.push(failure(&e.message, e.file.as_deref(), e.line, e.column), false);
                run.outcome.lock().unwrap().1 = Some(clip(e.message.clone()));
                "error"
            }
            (Err(e), None) => {
                // The engine itself failed (a trap). The script is not to blame for the wording.
                eprintln!("run {}: engine failure: {e:?}", run.id);
                run.push(failure(&format!("The script engine stopped: {}", e.root_cause()), None, None, None), false);
                "error"
            }
        };
        // The store goes first: what the packages hold for this run is released before "end" is sent.
        drop(store);
        eprintln!("run {}: {result} after {ms} ms", run.id);
        run.outcome.lock().unwrap().0 = result;
        run.push(format!("{{\"type\":\"end\",\"time\":{},\"result\":\"{result}\",\"ms\":{ms}}}", now_ms()), true);
    }
}

/// Random bytes from the operating system's generator (/dev/urandom), for `wasi:random/random`.
/// Where that cannot be read (work on a Windows PC), they come from `random` below, which is fine
/// for trying things out but not for secrets.
fn os_random(bytes: &mut [u8]) {
    #[cfg(unix)]
    {
        use std::io::Read;
        static URANDOM: std::sync::OnceLock<Option<std::fs::File>> = std::sync::OnceLock::new();
        let file = URANDOM.get_or_init(|| {
            let file = std::fs::File::open("/dev/urandom");
            if let Err(e) = &file {
                eprintln!("cannot open /dev/urandom ({e}): random numbers for scripts come from hash seeds instead");
            }
            file.ok()
        });
        if let Some(mut file) = file.as_ref() {
            if file.read_exact(bytes).is_ok() {
                return;
            }
        }
    }
    for chunk in bytes.chunks_mut(8) {
        chunk.copy_from_slice(&random().to_le_bytes()[..chunk.len()]);
    }
}

/// Random numbers for the engine's hash seeds. The standard library seeds every RandomState from
/// the operating system.
fn random() -> u64 {
    use std::hash::{BuildHasher, Hasher};
    std::collections::hash_map::RandomState::new().build_hasher().finish()
}

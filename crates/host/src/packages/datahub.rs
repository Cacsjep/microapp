//! The datahub package, native side: read and publish topics of the Device Data Hub through its
//! client library (libdevice-data-hub-client-c.so.0, functions dh_*). Signatures are from the
//! headers in datahub/ (client.h, common.h, subscriber.h, writer.h) of ACAP Native SDK 12.11.0;
//! the API came with SDK 12.10. The library is opened at start (dlopen), never linked, so the
//! build image can stay older. The Message Broker library (libmdb) is not used.
//!
//! What the headers say, and what this file relies on:
//! - Every object is an opaque pointer. What a `dh_*_create*` or `dh_client_get_*` call returns is
//!   ours to destroy; strings and objects read from another object belong to that object.
//! - A failing call puts a DHError into its `error` parameter, which is ours to destroy.
//! - Callbacks run on threads of the library, which needs no GLib main loop. A sample is valid
//!   only during the callback. `dh_client_destroy` blocks until running callbacks have returned,
//!   and none comes after it.
//! - The headers do not promise thread safety, so every call on a client is made by the thread of
//!   the run that owns it.
//! - Payloads are JSON text. A topic must be created, with a definition, before it can be written.
//!
//! A data callback copies the sample into a bounded queue; the run reads the queue in `wait`.
//! Callbacks get a number as user data, never a pointer: the number is looked up in a registry, so
//! a callback that arrives after its subscription has ended finds nothing and touches nothing.
//!
//! One run = one `Session` (a field of `State`): its client is created and connected at the first
//! call, and is destroyed, with every subscription and writer, when the run's state is dropped,
//! however the run ended. A topic a script publishes on exists while a writer for it is open.

use crate::bindings::host::datahub::hub as wit;
use crate::glib;
use crate::run::State;
use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::ffi::{c_char, c_void, CStr, CString};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// A queue holds at most this many messages and bytes; the oldest are discarded first.
const QUEUE_MESSAGES: usize = 64;
const QUEUE_BYTES: usize = 2 * 1024 * 1024;
/// Subscriptions and writers one run can hold.
const MAX_SUBSCRIPTIONS: usize = 16;
const MAX_WRITERS: usize = 16;
/// Longest step of a wait, so Stop is noticed.
const STEP: Duration = Duration::from_millis(100);
/// Scripts publish on topics that start with this: the part of the hub that belongs to this app
/// ("acap." and the app name).
const OWN: &str = "acap.microservices.";
/// The own topics that app/manifest.json names (resources.deviceDataHub.accessControlList):
/// OWN + "topic1" to OWN + "topic16". AXIS OS 12 (seen on 12.11) gives an app exactly the topics
/// its manifest names, with no wildcard, so a script cannot invent a name there. Keep in step
/// with the manifest.
const LISTED: u32 = 16;
/// Added to the error codes of the library (DHErrorCode, 0 to 27), so that 0 stays "this package".
const NATIVE: u32 = 1000;
/// DH_ERR_TOPIC_EXISTS and DH_ERR_AUTHORIZATION_FAILED.
const TOPIC_EXISTS: u32 = NATIVE + 12;
const DENIED: u32 = NATIVE + 23;

/// The own topics as an error message names them.
fn listed() -> String {
    format!("\"{OWN}topic1\" to \"{OWN}topic{LISTED}\"")
}

#[derive(Clone)]
pub struct HubError {
    pub code: u32,
    pub message: String,
}

fn own(message: impl Into<String>) -> HubError {
    HubError { code: 0, message: message.into() }
}

/// A mutex that a panicking thread has left is still usable here: the data is plain.
fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn now_ms() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as f64).unwrap_or(0.0)
}

pub struct Message {
    pub topic: String,
    pub data: String,
    pub time: f64,
    pub dropped: u32,
}

/// The messages of one subscription, between the library's thread and the run.
#[derive(Default)]
pub struct Queue {
    inner: Mutex<Inner>,
    changed: Condvar,
}

#[derive(Default)]
struct Inner {
    list: VecDeque<Message>,
    bytes: usize,
    /// Messages discarded since the last one that was put in the queue.
    dropped: u32,
}

impl Queue {
    /// Called on the library's thread. Never blocks: when the queue is full the oldest go.
    fn push(&self, topic: String, data: String, time: f64) {
        let mut q = lock(&self.inner);
        if data.len() > QUEUE_BYTES {
            q.dropped += 1;
            return;
        }
        while q.list.len() >= QUEUE_MESSAGES || q.bytes + data.len() > QUEUE_BYTES {
            match q.list.pop_front() {
                Some(old) => {
                    q.bytes -= old.data.len();
                    q.dropped += 1 + old.dropped;
                }
                None => break,
            }
        }
        q.bytes += data.len();
        let dropped = std::mem::take(&mut q.dropped);
        q.list.push_back(Message { topic, data, time, dropped });
        self.changed.notify_all();
    }

    fn pop(&self) -> Option<Message> {
        let mut q = lock(&self.inner);
        let m = q.list.pop_front()?;
        q.bytes -= m.data.len();
        Some(m)
    }

    /// Sleeps until something changes, at most `step`.
    fn sleep(&self, step: Duration) {
        let q = lock(&self.inner);
        if q.list.is_empty() {
            let _ = self.changed.wait_timeout(q, step);
        }
    }
}

/// The Device Data Hub of this device, or a stand-in.
pub trait Hub: Send + Sync {
    fn connect(&self) -> Result<Box<dyn Connection>, HubError>;
}

/// The connection of one run. Dropping it closes it; its subscriptions and writers go first.
pub trait Connection: Send {
    fn topics(&mut self) -> Result<Vec<String>, HubError>;
    /// The definition of a topic, as JSON text.
    fn describe(&mut self, topic: &str) -> Result<String, HubError>;
    /// Starts a subscription that fills `queue`. Dropping the returned value ends it.
    fn subscribe(&mut self, topic: &str, queue: Arc<Queue>) -> Result<Box<dyn Send>, HubError>;
    /// Creates the topic if it does not exist, and a writer for it. Dropping the writer closes it.
    fn writer(&mut self, topic: &str) -> Result<Box<dyn Writer>, HubError>;
    /// Removes a topic this app has created.
    fn delete(&mut self, topic: &str) -> Result<(), HubError>;
    /// Set when the connection broke; nothing more arrives on it.
    fn failed(&self) -> Option<HubError>;
}

pub trait Writer: Send {
    /// Publishes one message. `data` is JSON text.
    fn publish(&mut self, data: &str) -> Result<(), HubError>;
}

/// What a run holds of this package.
pub type Handle = Arc<dyn Hub>;

/// Opens the package: the camera's library, or a stand-in for work on a PC.
pub fn open(dev: bool) -> Result<Handle, String> {
    if dev {
        return Ok(Arc::new(Fake::default()));
    }
    Ok(Arc::new(Native::open()?))
}

// ---- The per-run part ----

struct Subscription {
    queue: Arc<Queue>,
    /// Dropping this ends the subscription in the library.
    _native: Box<dyn Send>,
}

struct Publisher {
    topic: String,
    native: Box<dyn Writer>,
}

/// The connection, subscriptions and writers of one run. It is a field of `State`, so it is
/// dropped when the run ends (finished, error, Stop, memory limit), and that releases everything.
#[derive(Default)]
pub struct Session {
    subscriptions: BTreeMap<u32, Subscription>,
    writers: BTreeMap<u32, Publisher>,
    /// Subscriptions and writers share the numbers, so one is never taken for the other.
    last_id: u32,
    connection: Option<Box<dyn Connection>>,
}

impl Drop for Session {
    fn drop(&mut self) {
        // Subscriptions and writers first, then the topics of the writers, then the connection.
        self.subscriptions.clear();
        let topics: BTreeSet<String> = std::mem::take(&mut self.writers).into_values().map(|w| w.topic).collect();
        if let Some(connection) = self.connection.as_mut().filter(|c| c.failed().is_none()) {
            for topic in topics {
                let _ = connection.delete(&topic);
            }
        }
        self.connection = None;
    }
}

impl Session {
    fn connection(&mut self, hub: &dyn Hub) -> Result<&mut Box<dyn Connection>, HubError> {
        if self.connection.as_ref().is_some_and(|c| c.failed().is_some()) {
            // A broken connection cannot be used again: start over.
            self.subscriptions.clear();
            self.writers.clear();
            self.connection = None;
        }
        if self.connection.is_none() {
            self.connection = Some(hub.connect()?);
        }
        Ok(self.connection.as_mut().unwrap())
    }

    fn topics(&mut self, hub: &dyn Hub) -> Result<Vec<String>, HubError> {
        let mut list = self.connection(hub)?.topics()?;
        list.sort();
        Ok(list)
    }

    fn describe(&mut self, hub: &dyn Hub, topic: &str) -> Result<String, HubError> {
        name(topic)?;
        self.connection(hub)?.describe(topic)
    }

    fn subscribe(&mut self, hub: &dyn Hub, topic: &str) -> Result<u32, HubError> {
        name(topic)?;
        if self.subscriptions.len() >= MAX_SUBSCRIPTIONS {
            return Err(own(format!("A run can hold at most {MAX_SUBSCRIPTIONS} subscriptions")));
        }
        let queue = Arc::new(Queue::default());
        let native = self.connection(hub)?.subscribe(topic, queue.clone())?;
        self.last_id += 1;
        self.subscriptions.insert(self.last_id, Subscription { queue, _native: native });
        Ok(self.last_id)
    }

    fn wait(&mut self, sub: u32, ms: u32, cancelled: &dyn Fn() -> bool) -> Result<Option<Message>, HubError> {
        let queue = self.subscriptions.get(&sub).map(|s| s.queue.clone()).ok_or_else(|| own(format!("There is no subscription {sub}")))?;
        let deadline = Instant::now() + Duration::from_millis(ms as u64);
        loop {
            if let Some(message) = queue.pop() {
                return Ok(Some(message));
            }
            if let Some(e) = self.connection.as_ref().and_then(|c| c.failed()) {
                return Err(HubError { code: e.code, message: format!("The connection to the Device Data Hub was lost: {}", e.message) });
            }
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() || cancelled() {
                return Ok(None);
            }
            queue.sleep(left.min(STEP));
        }
    }

    fn unsubscribe(&mut self, sub: u32) -> Result<(), HubError> {
        self.subscriptions.remove(&sub).map(|_| ()).ok_or_else(|| own(format!("There is no subscription {sub}")))
    }

    fn writer(&mut self, hub: &dyn Hub, topic: &str) -> Result<u32, HubError> {
        name(topic)?;
        if !topic.starts_with(OWN) || topic.len() == OWN.len() {
            return Err(own(format!("A script can publish only on the app's own topics, {}", listed())));
        }
        if self.writers.len() >= MAX_WRITERS {
            return Err(own(format!("A run can hold at most {MAX_WRITERS} writers")));
        }
        let native = self.connection(hub)?.writer(topic).map_err(|e| match e.code {
            // AXIS OS 12 allows exactly the topics the manifest names; the device's own text does not say so.
            DENIED => HubError { code: e.code, message: format!("The device does not let this app publish on \"{topic}\". Use one of the topics named in the app's manifest, {}", listed()) },
            _ => e,
        })?;
        self.last_id += 1;
        self.writers.insert(self.last_id, Publisher { topic: topic.to_string(), native });
        Ok(self.last_id)
    }

    fn publish(&mut self, writer: u32, data: &str) -> Result<(), HubError> {
        let w = self.writers.get_mut(&writer).ok_or_else(|| own(format!("There is no writer {writer}")))?;
        // The device takes any JSON value, but delivers only objects (seen on AXIS OS 12.11: a
        // number or a text is accepted and never arrives).
        if !data.trim_start().starts_with('{') {
            return Err(own("The data must be a JSON object, for example JSON.stringify({ value: 1 })"));
        }
        w.native.publish(data)
    }

    fn close(&mut self, writer: u32) -> Result<(), HubError> {
        let w = self.writers.remove(&writer).ok_or_else(|| own(format!("There is no writer {writer}")))?;
        let topic = w.topic;
        drop(w.native);
        // The topic goes with its last writer.
        if !self.writers.values().any(|other| other.topic == topic) {
            if let Some(connection) = self.connection.as_mut().filter(|c| c.failed().is_none()) {
                connection.delete(&topic)?;
            }
        }
        Ok(())
    }
}

/// A topic name as the library can take it. Whether it is a valid name is the device's decision.
fn name(topic: &str) -> Result<(), HubError> {
    if topic.is_empty() {
        return Err(own("The topic must not be empty"));
    }
    if topic.len() > 256 || topic.chars().any(|c| c.is_control() || c == '"' || c == '\\') {
        return Err(own("The topic is not a valid name"));
    }
    Ok(())
}

// ---- The script-facing functions (the WIT interface), on the state of a run ----

fn wit_error(e: HubError) -> wit::Error {
    wit::Error { code: e.code, message: e.message }
}

/// Runs `f` with the run's session and a way to ask whether the run should end.
fn with_session<T>(state: &mut State, f: impl FnOnce(&mut Session, &dyn Hub, &dyn Fn() -> bool) -> Result<T, HubError>) -> Result<T, wit::Error> {
    let hub = state.packages.datahub.clone().ok_or_else(|| wit_error(own("datahub is not available on this device")))?;
    // The session is taken out for the call, so the state itself can be asked about Stop meanwhile.
    let mut session = std::mem::take(&mut state.datahub);
    let result = f(&mut session, &*hub, &|| state.cancelled());
    state.datahub = session;
    result.map_err(wit_error)
}

impl wit::Host for State {
    fn topics(&mut self) -> Result<Vec<String>, wit::Error> {
        with_session(self, |s, hub, _| s.topics(hub))
    }
    fn describe(&mut self, topic: String) -> Result<String, wit::Error> {
        with_session(self, |s, hub, _| s.describe(hub, &topic))
    }
    fn subscribe(&mut self, topic: String) -> Result<u32, wit::Error> {
        with_session(self, |s, hub, _| s.subscribe(hub, &topic))
    }
    fn wait(&mut self, sub: u32, ms: u32) -> Result<Option<wit::Message>, wit::Error> {
        let message = with_session(self, |s, _, cancelled| s.wait(sub, ms, cancelled))?;
        Ok(message.map(|m| wit::Message { topic: m.topic, data: m.data, time: m.time, dropped: m.dropped }))
    }
    fn unsubscribe(&mut self, sub: u32) -> Result<(), wit::Error> {
        with_session(self, |s, _, _| s.unsubscribe(sub))
    }
    fn writer(&mut self, topic: String) -> Result<u32, wit::Error> {
        with_session(self, |s, hub, _| s.writer(hub, &topic))
    }
    fn publish(&mut self, writer: u32, data: String) -> Result<(), wit::Error> {
        with_session(self, |s, _, _| s.publish(writer, &data))
    }
    fn close(&mut self, writer: u32) -> Result<(), wit::Error> {
        with_session(self, |s, _, _| s.close(writer))
    }
}

// ---- The native library ----

/// Every object of the library is an opaque pointer.
type Raw = *mut c_void;
type Const = *const c_void;
/// `DHError** error`: where a failing call puts an error that is ours to destroy.
type Fail = *mut Raw;
/// DHOnConnectionUpdateCallback(DHConnectionState update, void* user_data).
type OnConnection = unsafe extern "C" fn(u32, Raw);
/// DHOnDataCallback(const DHTopicSample* topic_sample, void* user_data).
type OnData = unsafe extern "C" fn(Const, Raw);

// DHConnectionState, DHLogLevel, DHLogTarget (client.h) and DHStartFrom (subscriber.h).
const DH_CONN_DISCONNECTED: u32 = 0;
const DH_LOG_ERROR: u32 = 2;
const DH_LOG_TARGET_CONSOLE: u32 = 0;
const DH_START_FROM_NOW: u32 = 0;

/// The opened library and the functions looked up in it. The pointers stay valid while the
/// library is held, and it is held for the host's lifetime.
struct Lib {
    // client.h
    client_create: unsafe extern "C" fn(*const c_char, Fail) -> Raw,
    client_set_connection_update_callback: unsafe extern "C" fn(Raw, Option<OnConnection>, Raw, Fail) -> bool,
    client_connect: unsafe extern "C" fn(Raw, Fail) -> bool,
    client_disconnect: unsafe extern "C" fn(Raw, Fail) -> bool,
    client_destroy: unsafe extern "C" fn(Raw),
    client_set_logging: unsafe extern "C" fn(Raw, u32, u32, Fail) -> bool,
    client_create_topic: unsafe extern "C" fn(Raw, *const c_char, Fail) -> Raw,
    client_delete_topic: unsafe extern "C" fn(Raw, *const c_char, Fail) -> bool,
    client_get_topic_list: unsafe extern "C" fn(Raw, Fail) -> Raw,
    client_get_topic: unsafe extern "C" fn(Raw, *const c_char, Fail) -> Raw,
    client_create_writer: unsafe extern "C" fn(Raw, *const c_char, *const c_char, Fail) -> Raw,
    client_create_subscriber: unsafe extern "C" fn(Raw, *const c_char, Fail) -> Raw,
    // common.h
    error_get_message: unsafe extern "C" fn(Const) -> *const c_char,
    error_get_code: unsafe extern "C" fn(Const) -> u32,
    error_code_to_string: unsafe extern "C" fn(u32) -> *const c_char,
    error_destroy: unsafe extern "C" fn(Raw),
    timestamp_get_as_ms: unsafe extern "C" fn(Const) -> i64,
    topic_get_json_definition: unsafe extern "C" fn(Const, Fail) -> *const c_char,
    topic_destroy: unsafe extern "C" fn(Raw),
    topic_data_create: unsafe extern "C" fn() -> Raw,
    topic_data_destroy: unsafe extern "C" fn(Raw),
    topic_data_set_json_data: unsafe extern "C" fn(Raw, *const c_char, Fail) -> bool,
    topic_data_get_json_data: unsafe extern "C" fn(Const) -> *const c_char,
    topic_sample_get_topic_name: unsafe extern "C" fn(Const) -> *const c_char,
    topic_sample_get_timestamp: unsafe extern "C" fn(Const) -> Const,
    topic_sample_get_data: unsafe extern "C" fn(Const) -> Const,
    topic_list_get_count: unsafe extern "C" fn(Const) -> u32,
    topic_list_get_name: unsafe extern "C" fn(Const, u32) -> *const c_char,
    topic_list_destroy: unsafe extern "C" fn(Raw),
    // subscriber.h
    filter_create: unsafe extern "C" fn() -> Raw,
    filter_destroy: unsafe extern "C" fn(Raw),
    filter_add_topic_name: unsafe extern "C" fn(Raw, *const c_char, Fail) -> bool,
    subscribe_options_create: unsafe extern "C" fn() -> Raw,
    subscribe_options_destroy: unsafe extern "C" fn(Raw),
    subscribe_options_add_filter: unsafe extern "C" fn(Raw, Const, Fail) -> bool,
    subscribe_options_set_enable_data_updates: unsafe extern "C" fn(Raw, bool),
    subscribe_options_set_start_from: unsafe extern "C" fn(Raw, u32),
    subscriber_destroy: unsafe extern "C" fn(Raw),
    subscriber_set_data_callback: unsafe extern "C" fn(Raw, Option<OnData>, Raw, Fail) -> bool,
    subscriber_subscribe: unsafe extern "C" fn(Raw, Const, Fail) -> bool,
    // writer.h
    writer_destroy: unsafe extern "C" fn(Raw),
    writer_write_data: unsafe extern "C" fn(Raw, Const, Const, Const, Fail) -> bool,
    _library: libloading::Library,
}

struct Native(Arc<Lib>);

/// The library as the data callback reaches it (a callback gets no pointer of ours).
static LIB: OnceLock<Arc<Lib>> = OnceLock::new();

impl Native {
    /// Opens the library and connects once, to see that the Device Data Hub lets this app in.
    /// The error names what was missing.
    fn open() -> Result<Native, String> {
        unsafe {
            let library = glib::open("libdevice-data-hub-client-c.so.0")?;
            let lib = Arc::new(Lib {
                client_create: glib::symbol(&library, "dh_client_create")?,
                client_set_connection_update_callback: glib::symbol(&library, "dh_client_set_connection_update_callback")?,
                client_connect: glib::symbol(&library, "dh_client_connect")?,
                client_disconnect: glib::symbol(&library, "dh_client_disconnect")?,
                client_destroy: glib::symbol(&library, "dh_client_destroy")?,
                client_set_logging: glib::symbol(&library, "dh_client_set_logging")?,
                client_create_topic: glib::symbol(&library, "dh_client_create_topic")?,
                client_delete_topic: glib::symbol(&library, "dh_client_delete_topic")?,
                client_get_topic_list: glib::symbol(&library, "dh_client_get_topic_list")?,
                client_get_topic: glib::symbol(&library, "dh_client_get_topic")?,
                client_create_writer: glib::symbol(&library, "dh_client_create_writer")?,
                client_create_subscriber: glib::symbol(&library, "dh_client_create_subscriber")?,
                error_get_message: glib::symbol(&library, "dh_error_get_message")?,
                error_get_code: glib::symbol(&library, "dh_error_get_code")?,
                error_code_to_string: glib::symbol(&library, "dh_error_code_to_string")?,
                error_destroy: glib::symbol(&library, "dh_error_destroy")?,
                timestamp_get_as_ms: glib::symbol(&library, "dh_timestamp_get_as_ms")?,
                topic_get_json_definition: glib::symbol(&library, "dh_topic_get_json_definition")?,
                topic_destroy: glib::symbol(&library, "dh_topic_destroy")?,
                topic_data_create: glib::symbol(&library, "dh_topic_data_create")?,
                topic_data_destroy: glib::symbol(&library, "dh_topic_data_destroy")?,
                topic_data_set_json_data: glib::symbol(&library, "dh_topic_data_set_json_data")?,
                topic_data_get_json_data: glib::symbol(&library, "dh_topic_data_get_json_data")?,
                topic_sample_get_topic_name: glib::symbol(&library, "dh_topic_sample_get_topic_name")?,
                topic_sample_get_timestamp: glib::symbol(&library, "dh_topic_sample_get_timestamp")?,
                topic_sample_get_data: glib::symbol(&library, "dh_topic_sample_get_data")?,
                topic_list_get_count: glib::symbol(&library, "dh_topic_list_get_count")?,
                topic_list_get_name: glib::symbol(&library, "dh_topic_list_get_name")?,
                topic_list_destroy: glib::symbol(&library, "dh_topic_list_destroy")?,
                filter_create: glib::symbol(&library, "dh_filter_create")?,
                filter_destroy: glib::symbol(&library, "dh_filter_destroy")?,
                filter_add_topic_name: glib::symbol(&library, "dh_filter_add_topic_name")?,
                subscribe_options_create: glib::symbol(&library, "dh_subscribe_options_create")?,
                subscribe_options_destroy: glib::symbol(&library, "dh_subscribe_options_destroy")?,
                subscribe_options_add_filter: glib::symbol(&library, "dh_subscribe_options_add_filter")?,
                subscribe_options_set_enable_data_updates: glib::symbol(&library, "dh_subscribe_options_set_enable_data_updates")?,
                subscribe_options_set_start_from: glib::symbol(&library, "dh_subscribe_options_set_start_from")?,
                subscriber_destroy: glib::symbol(&library, "dh_subscriber_destroy")?,
                subscriber_set_data_callback: glib::symbol(&library, "dh_subscriber_set_data_callback")?,
                subscriber_subscribe: glib::symbol(&library, "dh_subscriber_subscribe")?,
                writer_destroy: glib::symbol(&library, "dh_writer_destroy")?,
                writer_write_data: glib::symbol(&library, "dh_writer_write_data")?,
                _library: library,
            });
            let native = Native(LIB.get_or_init(|| lib).clone());
            // The device refuses the connection when the manifest does not enable the Device Data Hub.
            native.connect().map_err(|e| format!("Device Data Hub: {}", e.message))?;
            Ok(native)
        }
    }
}

/// Copies a string that belongs to the library. A null pointer gives an empty text.
unsafe fn text(s: *const c_char) -> String {
    if s.is_null() {
        String::new()
    } else {
        CStr::from_ptr(s).to_string_lossy().into_owned()
    }
}

impl Lib {
    /// Copies an error the library has made into Rust and destroys it.
    unsafe fn take(&self, error: Raw) -> HubError {
        if error.is_null() {
            return own("The library gave no reason");
        }
        let code = (self.error_get_code)(error);
        let mut message = text((self.error_get_message)(error));
        let label = text((self.error_code_to_string)(code));
        (self.error_destroy)(error);
        if message.is_empty() {
            message = label;
        } else if !label.is_empty() && !message.contains(&label) {
            message = format!("{message} ({label})");
        }
        HubError { code: NATIVE + code, message }
    }

    /// The result of a call that returns true on success. An error the library made anyway is released.
    unsafe fn check(&self, ok: bool, error: Raw) -> Result<(), HubError> {
        if !ok {
            return Err(self.take(error));
        }
        if !error.is_null() {
            (self.error_destroy)(error);
        }
        Ok(())
    }
}

/// What the callbacks of a connection write to.
#[derive(Default)]
struct Link {
    failed: Mutex<Option<HubError>>,
}

/// Callback user data is a key into these maps, see the module comment.
static KEY: AtomicUsize = AtomicUsize::new(1);
static QUEUES: Mutex<Option<HashMap<usize, Arc<Queue>>>> = Mutex::new(None);
static LINKS: Mutex<Option<HashMap<usize, Arc<Link>>>> = Mutex::new(None);

fn register<T>(map: &Mutex<Option<HashMap<usize, Arc<T>>>>, value: Arc<T>) -> usize {
    let key = KEY.fetch_add(1, Ordering::Relaxed);
    lock(map).get_or_insert_with(HashMap::new).insert(key, value);
    key
}

fn unregister<T>(map: &Mutex<Option<HashMap<usize, Arc<T>>>>, key: usize) {
    if let Some(m) = lock(map).as_mut() {
        m.remove(&key);
    }
}

/// The lock is held only for the lookup, never while the value is used.
fn find<T>(map: &Mutex<Option<HashMap<usize, Arc<T>>>>, user_data: Raw) -> Option<Arc<T>> {
    lock(map).as_ref()?.get(&(user_data as usize)).cloned()
}

// The callbacks. They run on a thread of the library, copy what they are given and return at once.

unsafe extern "C" fn on_connection(state: u32, user_data: Raw) {
    if state == DH_CONN_DISCONNECTED {
        if let Some(link) = find(&LINKS, user_data) {
            *lock(&link.failed) = Some(own("disconnected"));
        }
    }
}

unsafe extern "C" fn on_data(sample: Const, user_data: Raw) {
    let Some(queue) = find(&QUEUES, user_data) else { return };
    let Some(lib) = LIB.get() else { return };
    if sample.is_null() {
        return;
    }
    // Topic name, time stamp and data belong to the sample, which is valid during this call.
    let data = (lib.topic_sample_get_data)(sample);
    let json = if data.is_null() { std::ptr::null() } else { (lib.topic_data_get_json_data)(data) };
    if json.is_null() {
        return;
    }
    let stamp = (lib.topic_sample_get_timestamp)(sample);
    let time = if stamp.is_null() { now_ms() } else { (lib.timestamp_get_as_ms)(stamp) as f64 };
    queue.push(text((lib.topic_sample_get_topic_name)(sample)), text(json), time);
}

impl Hub for Native {
    fn connect(&self) -> Result<Box<dyn Connection>, HubError> {
        let lib = self.0.clone();
        unsafe {
            let mut error = std::ptr::null_mut();
            let client = (lib.client_create)(c"microservices".as_ptr(), &mut error);
            if client.is_null() {
                return Err(lib.take(error));
            }
            // From here on dropping the connection releases the client.
            let link = Arc::new(Link::default());
            let connection = NativeConnection { lib: lib.clone(), key: register(&LINKS, link.clone()), link, client, last: 0 };
            // The library writes its own log lines to the app's output; errors are enough there.
            let mut error = std::ptr::null_mut();
            let _ = lib.check((lib.client_set_logging)(client, DH_LOG_ERROR, DH_LOG_TARGET_CONSOLE, &mut error), error);
            let mut error = std::ptr::null_mut();
            lib.check((lib.client_connect)(client, &mut error), error)?;
            let mut error = std::ptr::null_mut();
            lib.check((lib.client_set_connection_update_callback)(client, Some(on_connection), connection.key as Raw, &mut error), error)?;
            Ok(Box::new(connection))
        }
    }
}

struct NativeConnection {
    lib: Arc<Lib>,
    key: usize,
    link: Arc<Link>,
    client: Raw,
    /// Counts the subscribers and writers, for their names.
    last: u32,
}

// The client is used by one run thread at a time.
unsafe impl Send for NativeConnection {}

impl Drop for NativeConnection {
    fn drop(&mut self) {
        // First the registry entry: the disconnect below is not a failure to report.
        unregister(&LINKS, self.key);
        unsafe {
            let mut error = std::ptr::null_mut();
            let _ = self.lib.check((self.lib.client_disconnect)(self.client, &mut error), error);
            // Blocks until running callbacks have returned; none comes after it.
            (self.lib.client_destroy)(self.client);
        }
    }
}

fn c(text: &str) -> Result<CString, HubError> {
    CString::new(text).map_err(|_| own("The text must not contain a zero character"))
}

impl NativeConnection {
    fn label(&mut self, what: &str) -> CString {
        self.last += 1;
        CString::new(format!("microservices {what} {}", self.last)).unwrap_or_default()
    }
}

impl Connection for NativeConnection {
    fn topics(&mut self) -> Result<Vec<String>, HubError> {
        let lib = &self.lib;
        unsafe {
            let mut error = std::ptr::null_mut();
            let list = (lib.client_get_topic_list)(self.client, &mut error);
            if list.is_null() {
                return Err(lib.take(error));
            }
            // The names belong to the list: copy them, then release the list.
            let names = (0..(lib.topic_list_get_count)(list)).map(|i| text((lib.topic_list_get_name)(list, i))).filter(|n| !n.is_empty()).collect();
            (lib.topic_list_destroy)(list);
            Ok(names)
        }
    }

    fn describe(&mut self, topic: &str) -> Result<String, HubError> {
        let lib = &self.lib;
        let topic = c(topic)?;
        unsafe {
            let mut error = std::ptr::null_mut();
            let handle = (lib.client_get_topic)(self.client, topic.as_ptr(), &mut error);
            if handle.is_null() {
                return Err(lib.take(error));
            }
            // The text belongs to the topic object: copy it, then release the object.
            let mut error = std::ptr::null_mut();
            let json = (lib.topic_get_json_definition)(handle, &mut error);
            let result = if json.is_null() { Err(lib.take(error)) } else { Ok(text(json)) };
            (lib.topic_destroy)(handle);
            result
        }
    }

    fn subscribe(&mut self, topic: &str, queue: Arc<Queue>) -> Result<Box<dyn Send>, HubError> {
        let lib = self.lib.clone();
        let topic = c(topic)?;
        let label = self.label("subscriber");
        unsafe {
            // One subscriber per subscription: a subscriber can only end all its topics at once.
            let mut error = std::ptr::null_mut();
            let subscriber = (lib.client_create_subscriber)(self.client, label.as_ptr(), &mut error);
            if subscriber.is_null() {
                return Err(lib.take(error));
            }
            // From here on dropping `sub` releases the subscriber.
            let sub = NativeSubscription { lib: lib.clone(), key: register(&QUEUES, queue), subscriber };
            let mut error = std::ptr::null_mut();
            lib.check((lib.subscriber_set_data_callback)(subscriber, Some(on_data), sub.key as Raw, &mut error), error)?;
            // The options take a copy of the filter; the subscription takes a copy of the options.
            let (filter, options) = ((lib.filter_create)(), (lib.subscribe_options_create)());
            let result = (|| {
                if filter.is_null() || options.is_null() {
                    return Err(own("The library is out of memory"));
                }
                let mut error = std::ptr::null_mut();
                lib.check((lib.filter_add_topic_name)(filter, topic.as_ptr(), &mut error), error)?;
                let mut error = std::ptr::null_mut();
                lib.check((lib.subscribe_options_add_filter)(options, filter, &mut error), error)?;
                (lib.subscribe_options_set_enable_data_updates)(options, true);
                (lib.subscribe_options_set_start_from)(options, DH_START_FROM_NOW);
                let mut error = std::ptr::null_mut();
                lib.check((lib.subscriber_subscribe)(subscriber, options, &mut error), error)
            })();
            (lib.subscribe_options_destroy)(options);
            (lib.filter_destroy)(filter);
            result.map(|()| Box::new(sub) as Box<dyn Send>)
        }
    }

    fn writer(&mut self, topic: &str) -> Result<Box<dyn Writer>, HubError> {
        let lib = self.lib.clone();
        let label = self.label("writer");
        // `name()` has refused quotes and backslashes, so the name needs no escaping.
        // The form of the Axis example (object_detector.c). An empty schema allows every object.
        let definition = c(&format!("{{\"topic_name\":\"{topic}\",\"description\":\"Published by a Micro Services script\",\"version\":\"1.0.0\",\"data_schema\":{{}}}}"))?;
        let topic = c(topic)?;
        unsafe {
            let mut error = std::ptr::null_mut();
            let created = (lib.client_create_topic)(self.client, definition.as_ptr(), &mut error);
            let ours = !created.is_null();
            if created.is_null() {
                // A topic that is already there (left by a run that could not remove it) is used as it is.
                let e = lib.take(error);
                if e.code != TOPIC_EXISTS {
                    return Err(e);
                }
            } else {
                // Only the local object; the topic stays on the device.
                (lib.topic_destroy)(created);
            }
            let mut error = std::ptr::null_mut();
            let writer = (lib.client_create_writer)(self.client, label.as_ptr(), topic.as_ptr(), &mut error);
            if writer.is_null() {
                let failure = lib.take(error);
                // No writer was made, so nothing would remove a topic this call has just created.
                if ours {
                    let mut ignored = std::ptr::null_mut();
                    if !(lib.client_delete_topic)(self.client, topic.as_ptr(), &mut ignored) {
                        let _ = lib.take(ignored);
                    }
                }
                return Err(failure);
            }
            Ok(Box::new(NativeWriter { lib, writer }))
        }
    }

    fn delete(&mut self, topic: &str) -> Result<(), HubError> {
        let topic = c(topic)?;
        unsafe {
            let mut error = std::ptr::null_mut();
            self.lib.check((self.lib.client_delete_topic)(self.client, topic.as_ptr(), &mut error), error)
        }
    }

    fn failed(&self) -> Option<HubError> {
        lock(&self.link.failed).clone()
    }
}

struct NativeSubscription {
    lib: Arc<Lib>,
    key: usize,
    subscriber: Raw,
}

unsafe impl Send for NativeSubscription {}

impl Drop for NativeSubscription {
    fn drop(&mut self) {
        // First the registry entry: a callback that is still on its way then finds nothing.
        unregister(&QUEUES, self.key);
        // Ends the subscription as well.
        unsafe { (self.lib.subscriber_destroy)(self.subscriber) }
    }
}

struct NativeWriter {
    lib: Arc<Lib>,
    writer: Raw,
}

unsafe impl Send for NativeWriter {}

impl Drop for NativeWriter {
    fn drop(&mut self) {
        unsafe { (self.lib.writer_destroy)(self.writer) }
    }
}

impl Writer for NativeWriter {
    fn publish(&mut self, data: &str) -> Result<(), HubError> {
        let lib = &self.lib;
        let json = c(data)?;
        unsafe {
            let value = (lib.topic_data_create)();
            if value.is_null() {
                return Err(own("The library is out of memory"));
            }
            // The library parses the text: anything but JSON is refused here.
            let mut error = std::ptr::null_mut();
            let mut result = lib.check((lib.topic_data_set_json_data)(value, json.as_ptr(), &mut error), error);
            if result.is_ok() {
                // No instance keys (the topic has none) and no time stamp: the library sets the current time.
                let mut error = std::ptr::null_mut();
                result = lib.check((lib.writer_write_data)(self.writer, std::ptr::null(), value, std::ptr::null(), &mut error), error);
            }
            (lib.topic_data_destroy)(value);
            result
        }
    }
}

// ---- The stand-in for work on a PC (`--dev`) ----

/// A hub in memory: a message a script publishes reaches the subscriptions of the same host, and
/// one device topic gets a message every second. Like AXIS OS 12 it knows only the own topics
/// that the manifest names.
#[derive(Default)]
struct Fake(Arc<FakeHub>);

#[derive(Default)]
struct FakeHub {
    next: AtomicUsize,
    /// Topics that scripts have created, with the number of open writers.
    topics: Mutex<BTreeMap<String, usize>>,
    subscriptions: Mutex<HashMap<usize, (String, Arc<Queue>)>>,
}

const FAKE_TOPIC: &str = "com.axis.device.cpu.utilization.v1";

struct FakeConnection(Arc<FakeHub>);

/// Dropping it removes the subscription and stops the thread that makes the device messages.
struct FakeSubscription {
    hub: Arc<FakeHub>,
    key: usize,
    stop: Arc<AtomicBool>,
}

impl Drop for FakeSubscription {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        lock(&self.hub.subscriptions).remove(&self.key);
    }
}

struct FakeWriter {
    hub: Arc<FakeHub>,
    topic: String,
}

impl Drop for FakeWriter {
    fn drop(&mut self) {
        if let Some(count) = lock(&self.hub.topics).get_mut(&self.topic) {
            *count = count.saturating_sub(1);
        }
    }
}

impl Hub for Fake {
    fn connect(&self) -> Result<Box<dyn Connection>, HubError> {
        Ok(Box::new(FakeConnection(self.0.clone())))
    }
}

impl Connection for FakeConnection {
    fn topics(&mut self) -> Result<Vec<String>, HubError> {
        Ok(lock(&self.0.topics).keys().cloned().chain([FAKE_TOPIC.to_string()]).collect())
    }

    fn describe(&mut self, topic: &str) -> Result<String, HubError> {
        if topic == FAKE_TOPIC || lock(&self.0.topics).contains_key(topic) {
            let description = if topic == FAKE_TOPIC { "CPU utilization information" } else { "Published by a Micro Services script" };
            Ok(format!("{{\"description\":\"{description}\",\"keys\":[],\"qos\":{{\"durability\":\"VOLATILE\"}}}}"))
        } else {
            Err(HubError { code: NATIVE + 7, message: format!("Topic {topic} does not exist (DH_ERR_INVALID_TOPIC)") })
        }
    }

    fn subscribe(&mut self, topic: &str, queue: Arc<Queue>) -> Result<Box<dyn Send>, HubError> {
        // The rule of AXIS OS 12.11 for a name: parts of letters, digits, "_" and "-", separated by dots.
        if topic.split('.').any(|part| part.is_empty() || !part.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')) {
            return Err(HubError { code: NATIVE, message: format!("Request is invalid: \"{topic}\" is not a topic name (DH_ERR_INVALID_PARAMS)") });
        }
        let key = self.0.next.fetch_add(1, Ordering::Relaxed);
        lock(&self.0.subscriptions).insert(key, (topic.to_string(), queue.clone()));
        let stop = Arc::new(AtomicBool::new(false));
        if topic == FAKE_TOPIC {
            let stopped = stop.clone();
            std::thread::Builder::new()
                .name("fake datahub".into())
                .spawn(move || {
                    let mut n = 0;
                    while !stopped.load(Ordering::Relaxed) {
                        // In short steps, so the thread ends soon after its subscription.
                        n += 1;
                        std::thread::sleep(Duration::from_millis(100));
                        if n % 10 != 0 {
                            continue;
                        }
                        let load = 5 + (n / 10 * 7) % 20;
                        let data = format!("{{\"core_utilization\":[{load},{},{},{}],\"load_average\":[0.5,0.3,0.2],\"number_of_cores\":4,\"total_utilization\":{load}}}", load + 2, load / 2, load + 1);
                        queue.push(FAKE_TOPIC.to_string(), data, now_ms());
                    }
                })
                .map_err(|e| own(e.to_string()))?;
        }
        Ok(Box::new(FakeSubscription { hub: self.0.clone(), key, stop }))
    }

    fn writer(&mut self, topic: &str) -> Result<Box<dyn Writer>, HubError> {
        let number = topic.strip_prefix(OWN).and_then(|t| t.strip_prefix("topic")).and_then(|n| n.parse::<u32>().ok());
        if !number.is_some_and(|n| (1..=LISTED).contains(&n)) {
            return Err(HubError { code: DENIED, message: "User 'acap-microservices' is not allowed to perform this action (DH_ERR_AUTHORIZATION_FAILED)".into() });
        }
        *lock(&self.0.topics).entry(topic.to_string()).or_insert(0) += 1;
        Ok(Box::new(FakeWriter { hub: self.0.clone(), topic: topic.to_string() }))
    }

    fn delete(&mut self, topic: &str) -> Result<(), HubError> {
        lock(&self.0.topics).remove(topic);
        Ok(())
    }

    fn failed(&self) -> Option<HubError> {
        None
    }
}

impl Writer for FakeWriter {
    fn publish(&mut self, data: &str) -> Result<(), HubError> {
        // The device accepts JSON only.
        let bytes = data.as_bytes();
        if json_value(bytes, 0, 0).map(|end| skip_space(bytes, end)) != Some(bytes.len()) {
            return Err(HubError { code: NATIVE, message: "Invalid JSON string (DH_ERR_INVALID_PARAMS)".into() });
        }
        for (topic, queue) in lock(&self.hub.subscriptions).values() {
            if *topic == self.topic {
                queue.push(topic.clone(), data.to_string(), now_ms());
            }
        }
        Ok(())
    }
}

fn skip_space(s: &[u8], mut at: usize) -> usize {
    while s.get(at).is_some_and(|c| matches!(c, b' ' | b'\t' | b'\n' | b'\r')) {
        at += 1;
    }
    at
}

/// Checks that a JSON value starts at `at` and gives the position after it. Only the stand-in
/// needs this: on a camera the library parses the text.
fn json_value(s: &[u8], at: usize, depth: usize) -> Option<usize> {
    let at = skip_space(s, at);
    match *s.get(at)? {
        _ if depth > 64 => None,
        open @ (b'{' | b'[') => {
            let close = if open == b'{' { b'}' } else { b']' };
            let mut at = skip_space(s, at + 1);
            if s.get(at) == Some(&close) {
                return Some(at + 1);
            }
            loop {
                if open == b'{' {
                    at = skip_space(s, json_string(s, skip_space(s, at))?);
                    if s.get(at) != Some(&b':') {
                        return None;
                    }
                    at += 1;
                }
                at = skip_space(s, json_value(s, at, depth + 1)?);
                match *s.get(at)? {
                    b',' => at += 1,
                    c if c == close => return Some(at + 1),
                    _ => return None,
                }
            }
        }
        b'"' => json_string(s, at),
        b't' => s[at..].starts_with(b"true").then_some(at + 4),
        b'f' => s[at..].starts_with(b"false").then_some(at + 5),
        b'n' => s[at..].starts_with(b"null").then_some(at + 4),
        b'-' | b'0'..=b'9' => {
            let end = at + s[at..].iter().take_while(|c| matches!(c, b'-' | b'+' | b'.' | b'e' | b'E' | b'0'..=b'9')).count();
            std::str::from_utf8(&s[at..end]).ok()?.parse::<f64>().ok().map(|_| end)
        }
        _ => None,
    }
}

fn json_string(s: &[u8], at: usize) -> Option<usize> {
    if s.get(at) != Some(&b'"') {
        return None;
    }
    let mut at = at + 1;
    loop {
        match *s.get(at)? {
            b'"' => return Some(at + 1),
            b'\\' => at += 2,
            c if c < 0x20 => return None,
            _ => at += 1,
        }
    }
}

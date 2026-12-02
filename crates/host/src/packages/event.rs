//! The event package, native side: declare, send and receive events through the axevent library.
//! Signatures are from the axevent headers (ax_event.h, ax_event_handler.h,
//! ax_event_key_value_set.h, ax_event_types.h), ACAP Native SDK 12.5.0. The library is opened at
//! start (dlopen), never linked.
//!
//! The library delivers events in callbacks on the GLib main loop thread. A callback copies what
//! the subscription asked for out of the native event, frees it and puts the copy in the queue of
//! the subscription. The run takes it from there with `event.wait`. Callbacks get a number as
//! their user data, never a pointer, so a late callback of a released subscription finds nothing.

use crate::bindings::host::event::events as wit;
use crate::glib::{self, GError};
use crate::run::State;
use std::collections::{HashMap, VecDeque};
use std::ffi::{c_char, c_int, c_uint, c_void, CString};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Events kept per subscription until the script takes them; then the oldest are dropped.
const QUEUE: usize = 100;
/// A waiting call looks at Stop at least this often.
const STEP: Duration = Duration::from_millis(50);
/// How long `subscribe` gives the device to make the subscription active.
const SETTLE: Duration = Duration::from_millis(100);
/// How long `declare` waits for the device to register the event.
const DECLARE_WAIT: Duration = Duration::from_secs(5);

pub trait Events: Send + Sync {
    /// Starts a declaration. It can be sent once `declared` says so.
    fn declare(&self, values: &wit::Values, stateless: bool) -> Result<u32, wit::Error>;
    fn declared(&self, id: u32) -> bool;
    fn undeclare(&self, id: u32) -> Result<(), wit::Error>;
    fn send(&self, id: u32, values: &wit::Values) -> Result<(), wit::Error>;
    fn subscribe(&self, filter: &wit::Values) -> Result<u32, wit::Error>;
    /// The oldest event of the subscription that was not taken yet; waits up to `wait` for one.
    fn take(&self, sub: u32, wait: Duration) -> Option<wit::Event>;
    fn unsubscribe(&self, sub: u32) -> Result<(), wit::Error>;
}

/// What a run holds of this package.
pub type Handle = Arc<dyn Events>;

/// Opens the package: the camera's library, or events in memory for work on a PC.
pub fn open(dev: bool) -> Result<Handle, String> {
    if dev {
        return Ok(Arc::new(Fake::default()));
    }
    Ok(Arc::new(Lib(Native::open()?)))
}

/// The declarations and subscriptions of one run. Dropped with the run's state, however the run
/// ends, and releases them all.
/// Most declarations, and most subscriptions, one run may hold at a time. Each subscription costs the
/// host a queue and a copy of every matching event, outside the script's own memory limit.
const MAX_PER_RUN: usize = 16;

#[derive(Default)]
pub struct Scope {
    events: Option<Handle>,
    declarations: Vec<u32>,
    subscriptions: Vec<u32>,
}

impl Drop for Scope {
    fn drop(&mut self) {
        if let Some(events) = &self.events {
            for sub in self.subscriptions.drain(..) {
                let _ = events.unsubscribe(sub);
            }
            for id in self.declarations.drain(..) {
                let _ = events.undeclare(id);
            }
        }
    }
}

// ---- The script-facing functions (the WIT interface), on the state of a run ----

fn error(message: impl Into<String>) -> wit::Error {
    wit::Error { code: 0, message: message.into() }
}

fn handle(state: &mut State) -> Result<Handle, wit::Error> {
    let events = state.packages.event.clone().ok_or_else(|| error("event is not available on this device"))?;
    state.event.events.get_or_insert_with(|| events.clone());
    Ok(events)
}

fn remove(list: &mut Vec<u32>, id: u32, what: &str) -> Result<(), wit::Error> {
    let at = list.iter().position(|x| *x == id).ok_or_else(|| error(format!("{id} is not a {what} of this script")))?;
    list.swap_remove(at);
    Ok(())
}

impl wit::Host for State {
    fn declare(&mut self, values: wit::Values, stateless: bool) -> Result<u32, wit::Error> {
        let events = handle(self)?;
        if self.event.declarations.len() >= MAX_PER_RUN {
            return Err(error(format!("A script can hold {MAX_PER_RUN} declarations at a time; undeclare one first")));
        }
        let id = events.declare(&values, stateless)?;
        self.event.declarations.push(id);
        // The device registers the declaration a moment later; an event sent before that is lost.
        let until = Instant::now() + DECLARE_WAIT.min(self.time_left());
        while !events.declared(id) {
            if self.cancelled() || Instant::now() >= until {
                let _ = remove(&mut self.event.declarations, id, "declaration");
                let _ = events.undeclare(id);
                return Err(error("The device did not register the event in time"));
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        Ok(id)
    }

    fn send(&mut self, id: u32, values: wit::Values) -> Result<(), wit::Error> {
        let events = handle(self)?;
        if !self.event.declarations.contains(&id) {
            return Err(error(format!("{id} is not a declaration of this script")));
        }
        events.send(id, &values)
    }

    fn undeclare(&mut self, id: u32) -> Result<(), wit::Error> {
        let events = handle(self)?;
        remove(&mut self.event.declarations, id, "declaration")?;
        events.undeclare(id)
    }

    fn subscribe(&mut self, filter: wit::Values) -> Result<u32, wit::Error> {
        let events = handle(self)?;
        if self.event.subscriptions.len() >= MAX_PER_RUN {
            return Err(error(format!("A script can hold {MAX_PER_RUN} subscriptions at a time; unsubscribe one first")));
        }
        let sub = events.subscribe(&filter)?;
        self.event.subscriptions.push(sub);
        Ok(sub)
    }

    fn wait(&mut self, sub: u32, ms: u32) -> Result<Option<wit::Event>, wit::Error> {
        let events = handle(self)?;
        if !self.event.subscriptions.contains(&sub) {
            return Err(error(format!("{sub} is not a subscription of this script")));
        }
        let until = Instant::now() + Duration::from_millis(ms as u64);
        loop {
            let left = until.saturating_duration_since(Instant::now());
            if let Some(event) = events.take(sub, left.min(STEP)) {
                return Ok(Some(event));
            }
            if left.is_zero() || self.cancelled() {
                return Ok(None);
            }
        }
    }

    fn unsubscribe(&mut self, sub: u32) -> Result<(), wit::Error> {
        let events = handle(self)?;
        remove(&mut self.event.subscriptions, sub, "subscription")?;
        events.unsubscribe(sub)
    }
}

/// "tnsaxis:topic1" is the key "topic1" in the namespace "tnsaxis"; "port" has no namespace.
fn split(name: &str) -> (Option<&str>, &str) {
    match name.split_once(':') {
        Some((space, key)) => (Some(space), key),
        None => (None, name),
    }
}

/// topic0, topic1, ... say what kind of event it is; every other key carries a value.
fn is_topic(name: &str) -> bool {
    split(name).1.strip_prefix("topic").is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

/// A whole number that fits is an integer for the device.
fn whole(x: f64) -> Option<c_int> {
    (x.fract() == 0.0 && x >= c_int::MIN as f64 && x <= c_int::MAX as f64).then_some(x as c_int)
}

fn now_ms() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as f64).unwrap_or(0.0)
}

// ---- The native library ----

type Set = *mut c_void;
type AxEvent = *mut c_void;
type Error = *mut *mut GError;
type Get<T> = unsafe extern "C" fn(*const c_void, *const c_char, *const c_char, *mut T, Error) -> c_int;
type Mark = unsafe extern "C" fn(Set, *const c_char, *const c_char, Error) -> c_int;
type OnEvent = unsafe extern "C" fn(c_uint, AxEvent, *mut c_void);
type OnDeclared = unsafe extern "C" fn(c_uint, *mut c_void);
type OnUnsubscribed = unsafe extern "C" fn(c_uint, *mut c_void, *mut GError);

// AXEventValueType.
const INT: c_int = 0;
const BOOL: c_int = 1;
const DOUBLE: c_int = 2;
const STRING: c_int = 3;

/// The opened library, the functions looked up in it and the one event handler of the host.
/// The pointers stay valid while the library is held, which is the host's lifetime.
struct Native {
    handler: *mut c_void,
    set_new: unsafe extern "C" fn() -> Set,
    set_free: unsafe extern "C" fn(Set),
    add: unsafe extern "C" fn(Set, *const c_char, *const c_char, *const c_void, c_int, Error) -> c_int,
    mark_as_data: Mark,
    get_type: Get<c_int>,
    get_integer: Get<c_int>,
    get_boolean: Get<c_int>,
    get_double: Get<f64>,
    get_string: Get<*mut c_char>,
    event_new2: unsafe extern "C" fn(Set, *mut c_void) -> AxEvent,
    event_free: unsafe extern "C" fn(AxEvent),
    event_set: unsafe extern "C" fn(AxEvent) -> *const c_void,
    event_time: unsafe extern "C" fn(AxEvent) -> *mut c_void,
    declare: unsafe extern "C" fn(*mut c_void, Set, c_int, *mut c_uint, Option<OnDeclared>, *mut c_void, Error) -> c_int,
    undeclare: unsafe extern "C" fn(*mut c_void, c_uint, Error) -> c_int,
    send_event: unsafe extern "C" fn(*mut c_void, c_uint, AxEvent, Error) -> c_int,
    subscribe: unsafe extern "C" fn(*mut c_void, Set, *mut c_uint, OnEvent, *mut c_void, Error) -> c_int,
    unsubscribe: unsafe extern "C" fn(*mut c_void, c_uint, Option<OnUnsubscribed>, *mut c_void, Error) -> c_int,
    date_unix: unsafe extern "C" fn(*mut c_void) -> i64,
    date_microsecond: unsafe extern "C" fn(*mut c_void) -> c_int,
    tables: Mutex<Tables>,
    arrived: Condvar,
    _library: libloading::Library,
}

// ax_event_handler.h: "The functions in this module are thread safe." Key/value sets are not, and
// each one is made, used and freed inside one call on one thread.
unsafe impl Send for Native {}
unsafe impl Sync for Native {}

/// The callbacks find the library here.
static NATIVE: OnceLock<Native> = OnceLock::new();

#[derive(Default)]
struct Tables {
    /// The numbers scripts see. They are ours, not the library's handles.
    next: u32,
    declarations: HashMap<u32, Declaration>,
    subscriptions: HashMap<u32, Subscription>,
}

struct Declaration {
    native: c_uint,
    /// The device has registered it.
    ready: bool,
    /// Keys declared as floating point numbers: a whole number sent for them stays one.
    doubles: Vec<String>,
}

struct Subscription {
    native: c_uint,
    keys: Arc<Vec<Key>>,
    queue: VecDeque<wit::Event>,
}

/// A key as the script wrote it and as the library wants it.
struct Key {
    name: String,
    key: CString,
    space: Option<CString>,
}

impl Key {
    fn new(name: &str) -> Result<Key, wit::Error> {
        let c = |text: &str| CString::new(text).map_err(|_| error("A key must not contain a zero character"));
        let (space, key) = split(name);
        if key.is_empty() {
            return Err(error("A key must not be empty"));
        }
        Ok(Key { name: name.to_string(), key: c(key)?, space: space.map(c).transpose()? })
    }
    fn space(&self) -> *const c_char {
        self.space.as_ref().map_or(std::ptr::null(), |s| s.as_ptr())
    }
}

unsafe fn failure(error: *mut GError) -> wit::Error {
    let (code, message) = glib::take_error(error);
    wit::Error { code, message }
}

/// A key/value set that is freed when it goes out of scope.
struct Owned<'a>(&'a Native, Set);

impl Drop for Owned<'_> {
    fn drop(&mut self) {
        unsafe { (self.0.set_free)(self.1) }
    }
}

impl Native {
    /// Opens the library and creates the event handler. The error names what was missing.
    fn open() -> Result<&'static Native, String> {
        if let Some(native) = NATIVE.get() {
            return Ok(native);
        }
        let g = glib::glib()?;
        glib::main_loop()?;
        unsafe {
            let library = glib::open("libaxevent.so.1")?;
            let new: unsafe extern "C" fn() -> *mut c_void = glib::symbol(&library, "ax_event_handler_new")?;
            let mut native = Native {
                handler: std::ptr::null_mut(),
                set_new: glib::symbol(&library, "ax_event_key_value_set_new")?,
                set_free: glib::symbol(&library, "ax_event_key_value_set_free")?,
                add: glib::symbol(&library, "ax_event_key_value_set_add_key_value")?,
                mark_as_data: glib::symbol(&library, "ax_event_key_value_set_mark_as_data")?,
                get_type: glib::symbol(&library, "ax_event_key_value_set_get_value_type")?,
                get_integer: glib::symbol(&library, "ax_event_key_value_set_get_integer")?,
                get_boolean: glib::symbol(&library, "ax_event_key_value_set_get_boolean")?,
                get_double: glib::symbol(&library, "ax_event_key_value_set_get_double")?,
                get_string: glib::symbol(&library, "ax_event_key_value_set_get_string")?,
                event_new2: glib::symbol(&library, "ax_event_new2")?,
                event_free: glib::symbol(&library, "ax_event_free")?,
                event_set: glib::symbol(&library, "ax_event_get_key_value_set")?,
                event_time: glib::symbol(&library, "ax_event_get_time_stamp2")?,
                declare: glib::symbol(&library, "ax_event_handler_declare")?,
                undeclare: glib::symbol(&library, "ax_event_handler_undeclare")?,
                send_event: glib::symbol(&library, "ax_event_handler_send_event")?,
                subscribe: glib::symbol(&library, "ax_event_handler_subscribe")?,
                unsubscribe: glib::symbol(&library, "ax_event_handler_unsubscribe_and_notify")?,
                date_unix: glib::symbol(&g.library, "g_date_time_to_unix")?,
                date_microsecond: glib::symbol(&g.library, "g_date_time_get_microsecond")?,
                tables: Mutex::default(),
                arrived: Condvar::new(),
                _library: library,
            };
            native.handler = new();
            if native.handler.is_null() {
                return Err("ax_event_handler_new gave no handler".into());
            }
            // The handler lives as long as the host, so it is never freed.
            Ok(NATIVE.get_or_init(|| native))
        }
    }

    /// Builds a key/value set. A key in `doubles` is a floating point number also when its value is whole.
    fn set(&self, values: &wit::Values, doubles: &[String]) -> Result<(Owned<'_>, Vec<Key>), wit::Error> {
        let set = Owned(self, unsafe { (self.set_new)() });
        let mut keys = Vec::new();
        for (name, value) in values {
            let key = Key::new(name)?;
            let (int, double, text);
            // The library copies the value during the call. Text is passed as the string itself,
            // every other type as a pointer to the value; no value at all is a null pointer.
            let (pointer, kind): (*const c_void, c_int) = match value {
                None => (std::ptr::null(), STRING),
                Some(wit::Value::Text(t)) => {
                    text = CString::new(t.as_str()).map_err(|_| error("A value must not contain a zero character"))?;
                    (text.as_ptr().cast(), STRING)
                }
                Some(wit::Value::Flag(b)) => {
                    int = *b as c_int;
                    ((&int as *const c_int).cast(), BOOL)
                }
                Some(wit::Value::Number(x)) => match whole(*x).filter(|_| !doubles.contains(name)) {
                    Some(i) => {
                        int = i;
                        ((&int as *const c_int).cast(), INT)
                    }
                    None => {
                        double = *x;
                        ((&double as *const f64).cast(), DOUBLE)
                    }
                },
            };
            unsafe {
                let mut e = std::ptr::null_mut();
                if (self.add)(set.1, key.key.as_ptr(), key.space(), pointer, kind, &mut e) == 0 {
                    return Err(failure(e));
                }
            }
            keys.push(key);
        }
        Ok((set, keys))
    }

    /// Copies the values of `keys` out of a native event. Runs on the GLib thread.
    unsafe fn read(&self, event: AxEvent, keys: &[Key]) -> wit::Event {
        let set = (self.event_set)(event);
        let mut values = Vec::new();
        for k in keys {
            let (key, space) = (k.key.as_ptr(), k.space());
            let mut kind: c_int = -1;
            let mut e = std::ptr::null_mut();
            if set.is_null() || (self.get_type)(set, key, space, &mut kind, &mut e) == 0 {
                // The event does not have this key.
                if !e.is_null() {
                    glib::take_error(e);
                }
                continue;
            }
            let none = std::ptr::null_mut();
            let value = match kind {
                INT => {
                    let mut v: c_int = 0;
                    ((self.get_integer)(set, key, space, &mut v, none) != 0).then(|| wit::Value::Number(v as f64))
                }
                BOOL => {
                    let mut v: c_int = 0;
                    ((self.get_boolean)(set, key, space, &mut v, none) != 0).then(|| wit::Value::Flag(v != 0))
                }
                DOUBLE => {
                    let mut v: f64 = 0.0;
                    ((self.get_double)(set, key, space, &mut v, none) != 0).then(|| wit::Value::Number(v))
                }
                STRING => {
                    let mut v: *mut c_char = std::ptr::null_mut();
                    // The string is a copy that is ours to free.
                    ((self.get_string)(set, key, space, &mut v, none) != 0 && !v.is_null()).then(|| wit::Value::Text(glib::take_string(v)))
                }
                // An element item (XML) has no script form.
                _ => None,
            };
            values.push((k.name.clone(), value));
        }
        // The time stamp belongs to the event (ax_event_free releases it).
        let stamp = (self.event_time)(event);
        let time = if stamp.is_null() { now_ms() } else { (self.date_unix)(stamp) as f64 * 1000.0 + ((self.date_microsecond)(stamp) / 1000) as f64 };
        wit::Event { time, values }
    }

    fn number(&self) -> u32 {
        let mut t = self.tables.lock().unwrap();
        t.next = t.next.checked_add(1).unwrap_or(1);
        t.next
    }
}

/// An event that matches a subscription. `user_data` is the subscription's number.
unsafe extern "C" fn on_event(_subscription: c_uint, event: AxEvent, user_data: *mut c_void) {
    let Some(n) = NATIVE.get() else { return };
    let sub = user_data as usize as u32;
    let keys = n.tables.lock().unwrap().subscriptions.get(&sub).map(|s| s.keys.clone());
    if let Some(keys) = keys {
        let copy = n.read(event, &keys);
        if let Some(s) = n.tables.lock().unwrap().subscriptions.get_mut(&sub) {
            if s.queue.len() >= QUEUE {
                s.queue.pop_front();
            }
            s.queue.push_back(copy);
            n.arrived.notify_all();
        }
    }
    // The receiver of the callback frees the event.
    (n.event_free)(event);
}

/// The device has registered a declaration. `user_data` is the declaration's number.
unsafe extern "C" fn on_declared(_declaration: c_uint, user_data: *mut c_void) {
    let Some(n) = NATIVE.get() else { return };
    if let Some(d) = n.tables.lock().unwrap().declarations.get_mut(&(user_data as usize as u32)) {
        d.ready = true;
    }
}

unsafe extern "C" fn on_unsubscribed(_subscription: c_uint, _user_data: *mut c_void, error: *mut GError) {
    if !error.is_null() {
        // The error is ours to free.
        eprintln!("event: unsubscribe: {}", glib::take_error(error).1);
    }
}

/// The package on a camera. The tables' lock is never held during a call into the library,
/// because the library may be inside a callback that wants the same lock.
struct Lib(&'static Native);

impl Events for Lib {
    fn declare(&self, values: &wit::Values, stateless: bool) -> Result<u32, wit::Error> {
        let n = self.0;
        let doubles: Vec<String> = values.iter().filter(|(_, v)| matches!(v, Some(wit::Value::Number(x)) if whole(*x).is_none())).map(|(k, _)| k.clone()).collect();
        let (set, keys) = n.set(values, &doubles)?;
        unsafe {
            for key in keys.iter().filter(|k| !is_topic(&k.name)) {
                let mut e = std::ptr::null_mut();
                if (n.mark_as_data)(set.1, key.key.as_ptr(), key.space(), &mut e) == 0 {
                    return Err(failure(e));
                }
            }
            let id = n.number();
            n.tables.lock().unwrap().declarations.insert(id, Declaration { native: 0, ready: false, doubles });
            let (mut native, mut e) = (0, std::ptr::null_mut());
            if (n.declare)(n.handler, set.1, stateless as c_int, &mut native, Some(on_declared), id as usize as *mut c_void, &mut e) == 0 {
                n.tables.lock().unwrap().declarations.remove(&id);
                return Err(failure(e));
            }
            if let Some(d) = n.tables.lock().unwrap().declarations.get_mut(&id) {
                d.native = native;
            }
            Ok(id)
        }
    }

    fn declared(&self, id: u32) -> bool {
        self.0.tables.lock().unwrap().declarations.get(&id).is_some_and(|d| d.ready)
    }

    fn undeclare(&self, id: u32) -> Result<(), wit::Error> {
        let n = self.0;
        let d = n.tables.lock().unwrap().declarations.remove(&id).ok_or_else(|| error(format!("{id} is not a declaration")))?;
        unsafe {
            let mut e = std::ptr::null_mut();
            if (n.undeclare)(n.handler, d.native, &mut e) == 0 {
                return Err(failure(e));
            }
        }
        Ok(())
    }

    fn send(&self, id: u32, values: &wit::Values) -> Result<(), wit::Error> {
        let n = self.0;
        let (native, doubles) = match n.tables.lock().unwrap().declarations.get(&id) {
            Some(d) => (d.native, d.doubles.clone()),
            None => return Err(error(format!("{id} is not a declaration"))),
        };
        let (set, _) = n.set(values, &doubles)?;
        unsafe {
            // No time stamp: the library sets the current time. The event has its own copy of the set.
            let event = (n.event_new2)(set.1, std::ptr::null_mut());
            if event.is_null() {
                return Err(error("ax_event_new2 gave no event"));
            }
            let mut e = std::ptr::null_mut();
            let sent = (n.send_event)(n.handler, native, event, &mut e);
            (n.event_free)(event);
            if sent == 0 {
                return Err(failure(e));
            }
        }
        Ok(())
    }

    fn subscribe(&self, filter: &wit::Values) -> Result<u32, wit::Error> {
        let n = self.0;
        let (set, keys) = n.set(filter, &[])?;
        let sub = n.number();
        // In the table before the library knows it: the first event can come during the call.
        n.tables.lock().unwrap().subscriptions.insert(sub, Subscription { native: 0, keys: Arc::new(keys), queue: VecDeque::new() });
        unsafe {
            let (mut native, mut e) = (0, std::ptr::null_mut());
            if (n.subscribe)(n.handler, set.1, &mut native, on_event, sub as usize as *mut c_void, &mut e) == 0 {
                n.tables.lock().unwrap().subscriptions.remove(&sub);
                return Err(failure(e));
            }
            if let Some(s) = n.tables.lock().unwrap().subscriptions.get_mut(&sub) {
                s.native = native;
            }
        }
        // The device takes a moment to make the subscription active, and the library does not say
        // when it is (measured on AXIS OS 12: 7 to 12 ms). An event sent before that is missed, so
        // a script that subscribes and sends at once would not get its own event.
        std::thread::sleep(SETTLE);
        Ok(sub)
    }

    fn take(&self, sub: u32, wait: Duration) -> Option<wit::Event> {
        let n = self.0;
        let until = Instant::now() + wait;
        let mut t = n.tables.lock().unwrap();
        loop {
            if let Some(event) = t.subscriptions.get_mut(&sub)?.queue.pop_front() {
                return Some(event);
            }
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return None;
            }
            t = n.arrived.wait_timeout(t, left).unwrap().0;
        }
    }

    fn unsubscribe(&self, sub: u32) -> Result<(), wit::Error> {
        let n = self.0;
        let s = n.tables.lock().unwrap().subscriptions.remove(&sub).ok_or_else(|| error(format!("{sub} is not a subscription")))?;
        unsafe {
            // Not ax_event_handler_unsubscribe: it blocks on the main loop, which another thread runs.
            let mut e = std::ptr::null_mut();
            if (n.unsubscribe)(n.handler, s.native, Some(on_unsubscribed), std::ptr::null_mut(), &mut e) == 0 {
                return Err(failure(e));
            }
        }
        Ok(())
    }
}

// ---- The stand-in ----

/// Events in memory, for work on a PC (`--dev`): a sent event reaches the subscriptions of the
/// same host whose filter it matches. There are no device events.
#[derive(Default)]
struct Fake {
    tables: Mutex<FakeTables>,
    arrived: Condvar,
}

#[derive(Default)]
struct FakeTables {
    next: u32,
    declarations: HashMap<u32, wit::Values>,
    subscriptions: HashMap<u32, (wit::Values, VecDeque<wit::Event>)>,
}

fn same(a: &wit::Value, b: &wit::Value) -> bool {
    match (a, b) {
        (wit::Value::Text(a), wit::Value::Text(b)) => a == b,
        (wit::Value::Number(a), wit::Value::Number(b)) => a == b,
        (wit::Value::Flag(a), wit::Value::Flag(b)) => a == b,
        _ => false,
    }
}

impl Events for Fake {
    fn declare(&self, values: &wit::Values, _stateless: bool) -> Result<u32, wit::Error> {
        for (name, _) in values {
            Key::new(name)?;
        }
        let mut t = self.tables.lock().unwrap();
        t.next += 1;
        let id = t.next;
        t.declarations.insert(id, values.clone());
        Ok(id)
    }

    fn declared(&self, id: u32) -> bool {
        self.tables.lock().unwrap().declarations.contains_key(&id)
    }

    fn undeclare(&self, id: u32) -> Result<(), wit::Error> {
        self.tables.lock().unwrap().declarations.remove(&id).map(|_| ()).ok_or_else(|| error(format!("{id} is not a declaration")))
    }

    fn send(&self, id: u32, values: &wit::Values) -> Result<(), wit::Error> {
        let mut t = self.tables.lock().unwrap();
        // The event: the declared keys, with the sent values in place of the start values.
        let mut event = t.declarations.get(&id).ok_or_else(|| error(format!("{id} is not a declaration")))?.clone();
        for (name, value) in values {
            match event.iter_mut().find(|(k, _)| k == name) {
                Some(slot) => slot.1 = value.clone(),
                None => return Err(wit::Error { code: 1, message: format!("The key {name} is not declared") }),
            }
        }
        let find = |name: &str| event.iter().find(|(k, _)| k == name).map(|(_, v)| v);
        for (filter, queue) in t.subscriptions.values_mut() {
            let matches = filter.iter().all(|(name, wanted)| match (find(name), wanted) {
                (None, _) => false,
                (Some(_), None) => true,
                (Some(has), Some(wanted)) => has.as_ref().is_some_and(|has| same(has, wanted)),
            });
            if matches {
                if queue.len() >= QUEUE {
                    queue.pop_front();
                }
                let values = filter.iter().map(|(name, _)| (name.clone(), find(name).cloned().flatten())).collect();
                queue.push_back(wit::Event { time: now_ms(), values });
            }
        }
        self.arrived.notify_all();
        Ok(())
    }

    fn subscribe(&self, filter: &wit::Values) -> Result<u32, wit::Error> {
        for (name, _) in filter {
            Key::new(name)?;
        }
        let mut t = self.tables.lock().unwrap();
        t.next += 1;
        let sub = t.next;
        t.subscriptions.insert(sub, (filter.clone(), VecDeque::new()));
        Ok(sub)
    }

    fn take(&self, sub: u32, wait: Duration) -> Option<wit::Event> {
        let until = Instant::now() + wait;
        let mut t = self.tables.lock().unwrap();
        loop {
            if let Some(event) = t.subscriptions.get_mut(&sub)?.1.pop_front() {
                return Some(event);
            }
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return None;
            }
            t = self.arrived.wait_timeout(t, left).unwrap().0;
        }
    }

    fn unsubscribe(&self, sub: u32) -> Result<(), wit::Error> {
        self.tables.lock().unwrap().subscriptions.remove(&sub).map(|_| ()).ok_or_else(|| error(format!("{sub} is not a subscription")))
    }
}

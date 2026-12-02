//! The param package, native side: device and app parameters through the axparameter library.
//! Signatures are from ax_parameter.h, ACAP Native SDK 12.5.0. The library is opened at start
//! (dlopen), never linked (see the spec, "Dynamic loading of binding packages").

use crate::bindings::host::param::params as wit;
use crate::glib::{self, GError};
use crate::run::State;
use std::collections::BTreeMap;
use std::ffi::{c_char, c_int, c_void, CString};
use std::sync::{Arc, Mutex};

pub struct ParamError {
    pub code: u32,
    pub message: String,
}

pub trait Params: Send + Sync {
    fn get(&self, name: &str) -> Result<String, ParamError>;
    fn set(&self, name: &str, value: &str) -> Result<(), ParamError>;
}

/// What a run holds of this package.
pub type Handle = Arc<dyn Params>;

/// Opens the package: the camera's library, or parameters in memory for work on a PC.
pub fn open(dev: bool) -> Result<Handle, String> {
    if dev {
        return Ok(Arc::new(Fake::new()));
    }
    Ok(Arc::new(Native::open(crate::APP_NAME)?))
}

// ---- The script-facing functions (the WIT interface), on the state of a run ----

fn handle(state: &State) -> Result<&dyn Params, wit::Error> {
    state.packages.param.as_deref().ok_or_else(|| wit::Error { code: 0, message: "param is not available on this device".into() })
}

fn wit_error(e: ParamError) -> wit::Error {
    wit::Error { code: e.code, message: e.message }
}

impl wit::Host for State {
    fn get(&mut self, name: String) -> Result<String, wit::Error> {
        handle(self)?.get(&name).map_err(wit_error)
    }
    fn set(&mut self, name: String, value: String) -> Result<(), wit::Error> {
        handle(self)?.set(&name, &value).map_err(wit_error)
    }
}

// ---- The native library ----

type AxHandle = *mut c_void;

/// The opened library and the functions looked up in it. The pointers stay valid while the
/// library is held.
struct Native {
    handle: AxHandle,
    free: unsafe extern "C" fn(AxHandle),
    get: unsafe extern "C" fn(AxHandle, *const c_char, *mut *mut c_char, *mut *mut GError) -> c_int,
    set: unsafe extern "C" fn(AxHandle, *const c_char, *const c_char, c_int, *mut *mut GError) -> c_int,
    _library: libloading::Library,
}

// One handle for the host's lifetime; every call goes through the mutex in `Locked`.
unsafe impl Send for Native {}

impl Native {
    /// Opens the library and creates the handle. The error names what was missing.
    fn open(app_name: &str) -> Result<Locked, String> {
        glib::glib()?;
        unsafe {
            let library = glib::open("libaxparameter.so.1")?;
            let new: unsafe extern "C" fn(*const c_char, *mut *mut GError) -> AxHandle = glib::symbol(&library, "ax_parameter_new")?;
            let mut native = Native {
                handle: std::ptr::null_mut(),
                free: glib::symbol(&library, "ax_parameter_free")?,
                get: glib::symbol(&library, "ax_parameter_get")?,
                set: glib::symbol(&library, "ax_parameter_set")?,
                _library: library,
            };
            let name = CString::new(app_name).map_err(|e| e.to_string())?;
            let mut error: *mut GError = std::ptr::null_mut();
            native.handle = new(name.as_ptr(), &mut error);
            if native.handle.is_null() {
                return Err(format!("ax_parameter_new: {}", glib::take_error(error).1));
            }
            Ok(Locked(Mutex::new(native)))
        }
    }
}

impl Drop for Native {
    fn drop(&mut self) {
        if !self.handle.is_null() {
            unsafe { (self.free)(self.handle) }
        }
    }
}

/// Calls into the library are serialized, one at a time.
struct Locked(Mutex<Native>);

fn c(text: &str, what: &str) -> Result<CString, ParamError> {
    CString::new(text).map_err(|_| ParamError { code: 0, message: format!("The {what} must not contain a zero character") })
}

unsafe fn failure(error: *mut GError) -> ParamError {
    let (code, message) = glib::take_error(error);
    ParamError { code, message }
}

impl Params for Locked {
    fn get(&self, name: &str) -> Result<String, ParamError> {
        let name = c(name, "name")?;
        let n = self.0.lock().unwrap();
        unsafe {
            let (mut value, mut error) = (std::ptr::null_mut::<c_char>(), std::ptr::null_mut());
            if (n.get)(n.handle, name.as_ptr(), &mut value, &mut error) == 0 {
                return Err(failure(error));
            }
            // Every returned string is copied into Rust and then freed.
            Ok(glib::take_string(value))
        }
    }

    fn set(&self, name: &str, value: &str) -> Result<(), ParamError> {
        let (name, value) = (c(name, "name")?, c(value, "value")?);
        let n = self.0.lock().unwrap();
        unsafe {
            let mut error = std::ptr::null_mut();
            // do_sync = TRUE: the device applies the value before the call returns.
            if (n.set)(n.handle, name.as_ptr(), value.as_ptr(), 1, &mut error) == 0 {
                return Err(failure(error));
            }
            Ok(())
        }
    }
}

/// Parameters in memory, for work on a PC (`--dev`).
struct Fake(Mutex<BTreeMap<String, String>>);

impl Fake {
    fn new() -> Fake {
        let mut m = BTreeMap::new();
        m.insert("Greeting".to_string(), "hello".to_string());
        m.insert("Interval".to_string(), "10".to_string());
        m.insert("root.Brand.ProdShortName".to_string(), "AXIS P3265-V (fake)".to_string());
        Fake(Mutex::new(m))
    }
}

impl Params for Fake {
    fn get(&self, name: &str) -> Result<String, ParamError> {
        self.0.lock().unwrap().get(name).cloned().ok_or_else(|| ParamError { code: 1, message: format!("Could not get parameter {name}") })
    }
    fn set(&self, name: &str, value: &str) -> Result<(), ParamError> {
        match self.0.lock().unwrap().get_mut(name) {
            Some(v) if !name.starts_with("root.") => {
                *v = value.to_string();
                Ok(())
            }
            _ => Err(ParamError { code: 2, message: format!("Could not set parameter {name}") }),
        }
    }
}

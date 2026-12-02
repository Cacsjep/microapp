//! GLib, shared by the binding packages whose native libraries are built on it (axparameter,
//! axevent, axstorage, ...). Like every native library it is opened at run time (dlopen), never
//! linked, and opened only once.
//!
//! - `glib()` gives the few GLib functions the packages need to release what a library returns.
//! - `take_error()` copies a GError into Rust and frees it.
//! - `main_loop()` makes sure a thread runs the default GLib main loop. Libraries that deliver
//!   callbacks (events, storage) need it; a package calls it once when it opens.

// Not every helper is used until the packages that need it are in.
#![allow(dead_code)]

use std::ffi::{c_char, c_int, c_void, CStr};
use std::sync::OnceLock;

#[repr(C)]
pub struct GError {
    pub domain: u32,
    pub code: c_int,
    pub message: *mut c_char,
}

pub struct Glib {
    pub g_free: unsafe extern "C" fn(*mut c_void),
    pub g_error_free: unsafe extern "C" fn(*mut GError),
    g_main_loop_new: unsafe extern "C" fn(*mut c_void, c_int) -> *mut c_void,
    g_main_loop_run: unsafe extern "C" fn(*mut c_void),
    /// The library itself, for packages that need further GLib functions (look them up with `get`).
    pub library: libloading::Library,
}

/// Opens a library by name. The error names the library, which is what the host log should say.
pub fn open(name: &str) -> Result<libloading::Library, String> {
    unsafe { libloading::Library::new(name) }.map_err(|e| format!("{name}: {e}"))
}

/// Looks up a function in an opened library, as a plain function pointer that stays valid while
/// the library is held. `T` must be the `unsafe extern "C" fn` type of the C declaration.
///
/// # Safety
/// The caller vouches that `T` matches the C function.
pub unsafe fn symbol<T: Copy>(library: &libloading::Library, name: &str) -> Result<T, String> {
    library.get::<T>(name.as_bytes()).map(|s| *s).map_err(|e| format!("{name}: {e}"))
}

pub fn glib() -> Result<&'static Glib, String> {
    static GLIB: OnceLock<Result<Glib, String>> = OnceLock::new();
    GLIB.get_or_init(|| unsafe {
        let library = open("libglib-2.0.so.0")?;
        Ok(Glib {
            g_free: symbol(&library, "g_free")?,
            g_error_free: symbol(&library, "g_error_free")?,
            g_main_loop_new: symbol(&library, "g_main_loop_new")?,
            g_main_loop_run: symbol(&library, "g_main_loop_run")?,
            library,
        })
    })
    .as_ref()
    .map_err(Clone::clone)
}

/// Copies a GError into Rust (code, message) and frees it. A null pointer gives a generic text.
///
/// # Safety
/// `error` must be null or a GError the caller owns.
pub unsafe fn take_error(error: *mut GError) -> (u32, String) {
    if error.is_null() {
        return (0, "The library gave no reason".into());
    }
    let e = &*error;
    let message = if e.message.is_null() { String::new() } else { CStr::from_ptr(e.message).to_string_lossy().into_owned() };
    let code = e.code as u32;
    if let Ok(g) = glib() {
        (g.g_error_free)(error);
    }
    (code, message)
}

/// Copies a string the library allocated into Rust and frees it with g_free.
///
/// # Safety
/// `text` must be null or a NUL-terminated string the caller owns.
pub unsafe fn take_string(text: *mut c_char) -> String {
    if text.is_null() {
        return String::new();
    }
    let s = CStr::from_ptr(text).to_string_lossy().into_owned();
    if let Ok(g) = glib() {
        (g.g_free)(text.cast());
    }
    s
}

/// Makes sure one thread runs the default GLib main loop for the host's lifetime. Callbacks of
/// GLib-based libraries arrive on that thread, so what they touch must be thread-safe.
pub fn main_loop() -> Result<(), String> {
    static STARTED: OnceLock<Result<(), String>> = OnceLock::new();
    STARTED
        .get_or_init(|| {
            let g = glib()?;
            // The loop object is created here and handed to the thread as a number: a raw pointer is not Send.
            let main_loop = unsafe { (g.g_main_loop_new)(std::ptr::null_mut(), 0) } as usize;
            let run = g.g_main_loop_run;
            std::thread::Builder::new()
                .name("glib".into())
                .spawn(move || unsafe { run(main_loop as *mut c_void) })
                .map(|_| ())
                .map_err(|e| format!("GLib main loop thread: {e}"))
        })
        .clone()
}

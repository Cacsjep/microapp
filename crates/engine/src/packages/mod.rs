//! The script side of the binding packages. Each package is a Rust module that puts its native
//! functions (calls to the imported WIT functions) on `__host`, and a JavaScript file that builds
//! the package's global object from them in the Go style. CLAUDE.md, "Adding a binding package".

mod param;
mod vapix;
mod storage;
mod overlay;
mod datahub;
mod event;
mod vdo;
mod kv;
mod files;
mod http;
mod db;
// One `mod` line per package.

use rquickjs::{Array, Ctx, IntoJs, Object};

pub struct Package {
    /// The package name: the WIT package, the global object in scripts, the name the host sends
    /// in `run(source, packages)` when this device has it.
    pub name: &'static str,
    /// Adds the package's native functions to `__host`.
    pub install: for<'js> fn(&Ctx<'js>, &Object<'js>) -> rquickjs::Result<()>,
    /// JavaScript that builds the global object from `__host` and `__lib`.
    pub glue: &'static str,
}

/// Every package the engine knows. One entry per package.
pub const ALL: &[Package] = &[param::PACKAGE, vapix::PACKAGE, storage::PACKAGE, overlay::PACKAGE, datahub::PACKAGE, event::PACKAGE, vdo::PACKAGE, kv::PACKAGE, files::PACKAGE, http::PACKAGE, db::PACKAGE];

/// Bytes from the host as a Uint8Array for the script.
pub fn bytes<'js>(ctx: Ctx<'js>, data: Vec<u8>) -> rquickjs::Result<rquickjs::TypedArray<'js, u8>> {
    rquickjs::TypedArray::new(ctx, data)
}

/// A Uint8Array from the script as bytes for the host.
pub fn take_bytes(data: &rquickjs::TypedArray<'_, u8>) -> Vec<u8> {
    // No script code runs while the slice is alive: it is copied at once.
    unsafe { data.as_bytes() }.map(|b| b.to_vec()).unwrap_or_default()
}

/// A binding result as the glue expects it: [true, value] or [false, message, code].
/// Map the package's own error record to (code, message) first.
pub fn answer<'js, T: IntoJs<'js>>(ctx: Ctx<'js>, result: Result<T, (u32, String)>) -> rquickjs::Result<Array<'js>> {
    let a = Array::new(ctx)?;
    match result {
        Ok(value) => {
            a.set(0, true)?;
            a.set(1, value)?;
        }
        Err((code, message)) => {
            a.set(0, false)?;
            a.set(1, message)?;
            a.set(2, code)?;
        }
    }
    Ok(a)
}

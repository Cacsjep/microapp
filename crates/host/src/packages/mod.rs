//! The binding packages. Each package is one WIT file (wit/deps/<name>/<name>.wit), one module here
//! (the native side) and one module in the engine (the script side). CLAUDE.md, "Adding a binding
//! package", lists every place a new package touches.
//!
//! A package opens its native library when the host starts (dlopen, never linked). If the library
//! or one of its functions is missing on this device, only that package is switched off: its
//! field here stays `None`, the editor does not offer it and scripts do not get its global object.

pub mod param;
pub mod vapix;
pub mod storage;
pub mod overlay;
pub mod datahub;
pub mod event;
pub mod vdo;
pub mod kv;
pub mod files;
pub mod http;
pub mod db;
// One `pub mod` line per package.

use std::sync::Arc;

/// What the opened packages give a run. One field per package, `None` when it is not available.
#[derive(Default)]
pub struct Packages {
    pub param: Option<param::Handle>,
    pub event: Option<event::Handle>,
    pub vdo: Option<vdo::Handle>,
    pub vapix: Option<vapix::Handle>,
    pub storage: Option<storage::Handle>,
    pub overlay: Option<overlay::Handle>,
    pub datahub: Option<datahub::Handle>,
    pub kv: Option<kv::Handle>,
    pub files: Option<files::Handle>,
    pub http: Option<http::Handle>,
    pub db: Option<db::Handle>,
}

/// A package as the editor sees it. The texts are generated from the WIT files (tools gen).
pub struct Info {
    pub name: &'static str,
    pub version: &'static str,
    pub dts: String,
    pub docs: &'static str,
    /// Why the package cannot be used on this device, if so.
    pub missing: Option<String>,
}

macro_rules! generated {
    ($name:literal, $ext:literal) => {
        include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/../../build/gen/", $name, $ext))
    };
}

macro_rules! info {
    ($name:literal, $missing:expr) => {
        Info {
            name: $name,
            version: generated!($name, ".version"),
            dts: generated!($name, ".d.ts").into(),
            docs: generated!($name, ".docs.json"),
            missing: $missing,
        }
    };
}

/// Opens one package and says in the host log when it is not available.
fn open<T>(name: &str, result: Result<T, String>) -> (Option<T>, Option<String>) {
    match result {
        Ok(handle) => (Some(handle), None),
        Err(reason) => {
            eprintln!("package {name} is not available: {reason}");
            (None, Some(reason))
        }
    }
}

/// Opens every package. `dev` is work on a PC: packages use stand-ins instead of the camera's libraries.
/// `files` are the user's files (for the files package and for packages that save into them),
/// `kv_file` is where the kv package keeps its store, `db_folder` where the db package keeps its
/// databases.
pub fn load(dev: bool, files: Arc<crate::files::Files>, kv_file: &str, db_folder: &str) -> (Arc<Packages>, Vec<Info>) {
    let mut packages = Packages::default();
    let mut infos = Vec::new();

    let (handle, missing) = open("param", param::open(dev));
    packages.param = handle;
    infos.push(info!("param", missing));

    let (handle, missing) = open("vapix", vapix::open(dev));
    packages.vapix = handle;
    infos.push(info!("vapix", missing));

    let (handle, missing) = open("storage", storage::open(dev));
    packages.storage = handle;
    infos.push(info!("storage", missing));

    let (handle, missing) = open("overlay", overlay::open(dev));
    packages.overlay = handle;
    infos.push(info!("overlay", missing));

    let (handle, missing) = open("datahub", datahub::open(dev));
    packages.datahub = handle;
    infos.push(info!("datahub", missing));

    let (handle, missing) = open("event", event::open(dev));
    packages.event = handle;
    infos.push(info!("event", missing));

    let (handle, missing) = open("vdo", vdo::open(dev, files.clone()));
    packages.vdo = handle;
    infos.push(info!("vdo", missing));

    let (handle, missing) = open("kv", kv::open(kv_file));
    packages.kv = handle;
    infos.push(info!("kv", missing));

    let (handle, missing) = open("files", files::open(files));
    packages.files = handle;
    infos.push(info!("files", missing));

    let (handle, missing) = open("http", http::open(dev));
    packages.http = handle;
    infos.push(info!("http", missing));

    let (handle, missing) = open("db", db::open(dev, db_folder));
    packages.db = handle;
    infos.push(info!("db", missing));
    // One block like the ones above per package.

    // log has no native library; console is the same functions under other names.
    let mut log = info!("log", None);
    log.dts.push_str(include_str!("../console.d.ts"));
    infos.push(log);
    (Arc::new(packages), infos)
}

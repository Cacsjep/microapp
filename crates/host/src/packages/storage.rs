//! The storage package, native side: edge storage (SD card, network share) through the axstorage
//! library. Signatures are from ax_storage.h, ACAP Native SDK 12.5.0. The library is opened at
//! start (dlopen), never linked.
//!
//! axstorage is asynchronous: a storage is set up with a callback, and status changes arrive as
//! callbacks on the GLib main loop. Scripts are synchronous, so this module hides that:
//!
//! - Every call into axstorage runs on the GLib main loop thread (as an idle job), the thread on
//!   which the library also delivers its callbacks. The script's call waits for the result in
//!   steps of 100 ms and gives up when the run is stopped or out of time.
//! - A storage is set up on the first file call that names it and then stays set up for the
//!   host's lifetime, not per run: setting up takes a moment, a run is short, and a release that
//!   is still under way would get in the way of the next run. The library's own rule is kept: when
//!   a storage announces that it is about to go away (unmount, card removal), it is released at
//!   once, and set up again on the next call when it is back.
//! - The file work itself is plain std::fs inside the folder axstorage gives the app.

use crate::bindings::host::storage::storages as wit;
use crate::run::State;
use std::collections::BTreeMap;
use std::ffi::{c_char, c_int, c_uint, c_void, CStr, CString};
use std::io::{Read as _, Write as _};
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc, Condvar, Mutex, MutexGuard, OnceLock};
use std::time::Duration;

use crate::glib::{self, GError};

/// Longest text or data of one write or append, and largest file that read returns. A script has 32 MB.
const MAX_TEXT: usize = 4 * 1024 * 1024;
/// Longest file name, with its folders.
const MAX_NAME: usize = 255;
/// Most files that `files` lists.
const MAX_FILES: usize = 1000;
/// Deepest folder level that `files` looks into.
const MAX_DEPTH: usize = 32;
/// A waiting call looks this often whether the run has ended.
const STEP: Duration = Duration::from_millis(100);

pub struct StorageError {
    pub code: u32,
    pub message: String,
}

// Our own error codes; 0 to 5 are the library's (AXStorageErrorCode).
const NO_SUCH_STORAGE: u32 = 100;
const NOT_AVAILABLE: u32 = 101;
const NOT_WRITABLE: u32 = 102;
const FULL: u32 = 103;
const BAD_NAME: u32 = 104;
const TOO_LARGE: u32 = 105;
const NOT_FOUND: u32 = 106;
const FILE_ERROR: u32 = 107;
const RUN_ENDED: u32 = 108;

fn fail<T>(code: u32, message: impl Into<String>) -> Result<T, StorageError> {
    Err(StorageError { code, message: message.into() })
}

pub struct Disk {
    pub id: String,
    pub available: bool,
    pub writable: bool,
    pub full: bool,
}

/// What a call is going to do in the folder.
#[derive(Clone, Copy, PartialEq)]
pub enum Need {
    Read,
    /// Needs a writable storage; allowed when it is full.
    Remove,
    /// Needs a writable storage that is not full.
    Write,
}

/// The app's folder on a storage, for the length of one call. While it is held, the storage is
/// not released.
pub struct Folder<'a> {
    pub path: PathBuf,
    _busy: Option<MutexGuard<'a, ()>>,
}

pub trait Storages: Send + Sync {
    fn disks(&self, cancelled: &dyn Fn() -> bool) -> Result<Vec<Disk>, StorageError>;
    /// The app's folder on the storage, set up if it was not. Waits for the setup, at most until
    /// `cancelled` turns true.
    fn folder(&self, id: &str, need: Need, cancelled: &dyn Fn() -> bool) -> Result<Folder<'_>, StorageError>;
}

/// What a run holds of this package.
pub type Handle = Arc<dyn Storages>;

/// Opens the package: the camera's library, or a folder in the temp directory for work on a PC.
pub fn open(dev: bool) -> Result<Handle, String> {
    if dev {
        return Ok(Arc::new(Fake::new()?));
    }
    glib::glib()?;
    glib::main_loop()?;
    let native = Native::open()?;
    if NATIVE.set(native).is_err() {
        return Err("the storage package was opened twice".into());
    }
    Ok(Arc::new(Camera(NATIVE.get().expect("set above"))))
}

// ---- The script-facing functions (the WIT interface), on the state of a run ----

fn handle(state: &State) -> Result<&dyn Storages, wit::Error> {
    state.packages.storage.as_deref().ok_or_else(|| wit::Error { code: 0, message: "storage is not available on this device".into() })
}

fn wit_error(e: StorageError) -> wit::Error {
    wit::Error { code: e.code, message: e.message }
}

/// The folder for a call of this run.
fn folder<'a>(state: &'a State, id: &str, need: Need) -> Result<Folder<'a>, wit::Error> {
    handle(state)?.folder(id, need, &|| state.cancelled()).map_err(wit_error)
}

impl wit::Host for State {
    fn disks(&mut self) -> Result<Vec<wit::Disk>, wit::Error> {
        let list = handle(self)?.disks(&|| self.cancelled()).map_err(wit_error)?;
        Ok(list.into_iter().map(|d| wit::Disk { id: d.id, available: d.available, writable: d.writable, full: d.full }).collect())
    }
    fn write(&mut self, id: String, name: String, text: String) -> Result<(), wit::Error> {
        check_text(&text).map_err(wit_error)?;
        let folder = folder(self, &id, Need::Write)?;
        write(&folder.path, &name, text.as_bytes(), false).map_err(wit_error)
    }
    fn append(&mut self, id: String, name: String, text: String) -> Result<(), wit::Error> {
        check_text(&text).map_err(wit_error)?;
        let folder = folder(self, &id, Need::Write)?;
        write(&folder.path, &name, text.as_bytes(), true).map_err(wit_error)
    }
    fn read(&mut self, id: String, name: String) -> Result<String, wit::Error> {
        let folder = folder(self, &id, Need::Read)?;
        let bytes = read(&folder.path, &name).map_err(wit_error)?;
        // Text only: bytes that are not UTF-8 become the replacement character.
        Ok(String::from_utf8(bytes).unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned()))
    }
    fn read_bytes(&mut self, id: String, name: String) -> Result<Vec<u8>, wit::Error> {
        let folder = folder(self, &id, Need::Read)?;
        read(&folder.path, &name).map_err(wit_error)
    }
    fn write_bytes(&mut self, id: String, name: String, bytes: Vec<u8>) -> Result<(), wit::Error> {
        if bytes.len() > MAX_TEXT {
            return Err(wit_error(StorageError { code: TOO_LARGE, message: "The data is larger than 4 MB".into() }));
        }
        let folder = folder(self, &id, Need::Write)?;
        write(&folder.path, &name, &bytes, false).map_err(wit_error)
    }
    fn files(&mut self, id: String) -> Result<Vec<wit::File>, wit::Error> {
        let folder = folder(self, &id, Need::Read)?;
        let list = files(&folder.path).map_err(wit_error)?;
        Ok(list.into_iter().map(|(name, size)| wit::File { name, size: size as f64 }).collect())
    }
    fn remove(&mut self, id: String, name: String) -> Result<(), wit::Error> {
        let folder = folder(self, &id, Need::Remove)?;
        remove(&folder.path, &name).map_err(wit_error)
    }
    fn free(&mut self, id: String) -> Result<f64, wit::Error> {
        let folder = folder(self, &id, Need::Read)?;
        free(&folder.path).map_err(wit_error)
    }
}

// ---- Files inside the app's folder ----

fn check_text(text: &str) -> Result<(), StorageError> {
    if text.len() > MAX_TEXT {
        return fail(TOO_LARGE, "The text is larger than 4 MB");
    }
    Ok(())
}

fn file_error<T>(name: &str, e: std::io::Error) -> Result<T, StorageError> {
    match e.kind() {
        std::io::ErrorKind::NotFound => fail(NOT_FOUND, format!("{name} does not exist")),
        _ => fail(FILE_ERROR, format!("{name}: {e}")),
    }
}

/// The path of a script's file name inside `root`. The name must be relative, without "." and
/// ".." parts, and no part of the way may be a link, so the result is always inside `root`.
/// With `create`, missing folders on the way are made.
fn resolve(root: &Path, name: &str, create: bool) -> Result<PathBuf, StorageError> {
    if name.is_empty() {
        return fail(BAD_NAME, "The file name is empty");
    }
    if name.len() > MAX_NAME {
        return fail(BAD_NAME, "The file name is longer than 255 characters");
    }
    if name.starts_with('/') {
        return fail(BAD_NAME, "The file name must be relative to the app's folder, not start with /");
    }
    if name.chars().any(|c| c == '\\' || c.is_control() || (cfg!(windows) && c == ':')) {
        return fail(BAD_NAME, "The file name contains a character that is not allowed");
    }
    let parts: Vec<&str> = name.split('/').collect();
    // The whole name is checked before the storage is touched.
    for part in &parts {
        match *part {
            "" => return fail(BAD_NAME, "The file name has an empty part"),
            "." | ".." => return fail(BAD_NAME, "The file name must not contain . or .. parts"),
            _ => {}
        }
    }
    let mut path = root.to_path_buf();
    for (i, part) in parts.iter().enumerate() {
        let last = i + 1 == parts.len();
        path.push(part);
        match std::fs::symlink_metadata(&path) {
            Ok(m) if m.file_type().is_symlink() => return fail(BAD_NAME, format!("{name} leads outside the app's folder")),
            Ok(m) if last && m.is_dir() => return fail(BAD_NAME, format!("{name} is a folder")),
            Ok(m) if !last && !m.is_dir() => return fail(BAD_NAME, format!("{part} is a file, not a folder")),
            Ok(_) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                if last {
                    break;
                }
                if !create {
                    return fail(NOT_FOUND, format!("{name} does not exist"));
                }
                if let Err(e) = std::fs::create_dir(&path) {
                    return file_error(name, e);
                }
            }
            Err(e) => return file_error(name, e),
        }
    }
    Ok(path)
}

/// Also used by the vdo package, which saves snapshots on a storage.
pub(crate) fn write(root: &Path, name: &str, bytes: &[u8], append: bool) -> Result<(), StorageError> {
    let path = resolve(root, name, true)?;
    let mut options = std::fs::OpenOptions::new();
    if append {
        options.append(true).create(true);
    } else {
        options.write(true).create(true).truncate(true);
    }
    options.open(&path).and_then(|mut f| f.write_all(bytes)).or_else(|e| file_error(name, e))
}

fn read(root: &Path, name: &str) -> Result<Vec<u8>, StorageError> {
    let path = resolve(root, name, false)?;
    let file = std::fs::File::open(&path).or_else(|e| file_error(name, e))?;
    let mut bytes = Vec::new();
    // One byte more than allowed shows that the file is too large, whatever its listed size says.
    file.take(MAX_TEXT as u64 + 1).read_to_end(&mut bytes).or_else(|e| file_error(name, e))?;
    if bytes.len() > MAX_TEXT {
        return fail(TOO_LARGE, format!("{name} is larger than 4 MB"));
    }
    Ok(bytes)
}

/// Every file below `root` as (name with / between folders, size), sorted by name. Links are skipped.
fn files(root: &Path) -> Result<Vec<(String, u64)>, StorageError> {
    fn walk(dir: &Path, prefix: &str, depth: usize, out: &mut Vec<(String, u64)>) -> std::io::Result<()> {
        for entry in std::fs::read_dir(dir)? {
            if out.len() >= MAX_FILES {
                return Ok(());
            }
            let entry = entry?;
            let name = format!("{prefix}{}", entry.file_name().to_string_lossy());
            let meta = std::fs::symlink_metadata(entry.path())?;
            if meta.is_file() {
                out.push((name, meta.len()));
            } else if meta.is_dir() && depth < MAX_DEPTH {
                walk(&entry.path(), &format!("{name}/"), depth + 1, out)?;
            }
        }
        Ok(())
    }
    let mut out = Vec::new();
    walk(root, "", 0, &mut out).or_else(|e| fail(FILE_ERROR, format!("The folder cannot be read: {e}")))?;
    out.sort();
    Ok(out)
}

fn remove(root: &Path, name: &str) -> Result<(), StorageError> {
    let path = resolve(root, name, false)?;
    std::fs::remove_file(&path).or_else(|e| file_error(name, e))?;
    // Folders exist only through the files in them: one that is empty now goes too.
    let mut dir = path.parent();
    while let Some(d) = dir {
        if d == root || std::fs::remove_dir(d).is_err() {
            break;
        }
        dir = d.parent();
    }
    Ok(())
}

/// Free space in bytes, as a user without special rights can use it.
#[cfg(all(unix, target_pointer_width = "64"))]
fn free(root: &Path) -> Result<f64, StorageError> {
    use std::os::unix::ffi::OsStrExt;
    // struct statvfs of bits/statvfs.h on a 64-bit Linux, where every field up to f_namemax is
    // 64 bits wide. The space after it is larger than the C structure's rest, to be safe.
    #[repr(C)]
    struct StatVfs {
        f_bsize: u64,
        f_frsize: u64,
        f_blocks: u64,
        f_bfree: u64,
        f_bavail: u64,
        f_files: u64,
        f_ffree: u64,
        f_favail: u64,
        f_fsid: u64,
        f_flag: u64,
        f_namemax: u64,
        rest: [u64; 8],
    }
    extern "C" {
        // sys/statvfs.h, part of libc.
        fn statvfs(file: *const c_char, buf: *mut StatVfs) -> c_int;
    }
    let Ok(path) = CString::new(root.as_os_str().as_bytes()) else {
        return fail(FILE_ERROR, "The folder name cannot be used");
    };
    let mut s = std::mem::MaybeUninit::<StatVfs>::zeroed();
    if unsafe { statvfs(path.as_ptr(), s.as_mut_ptr()) } != 0 {
        return fail(FILE_ERROR, format!("The free space cannot be read: {}", std::io::Error::last_os_error()));
    }
    let s = unsafe { s.assume_init() };
    Ok(s.f_bavail as f64 * s.f_frsize as f64)
}

/// Where the structure of statvfs is not known (a PC with Windows in `--dev`): a fixed stand-in.
#[cfg(not(all(unix, target_pointer_width = "64")))]
fn free(_root: &Path) -> Result<f64, StorageError> {
    if cfg!(windows) {
        return Ok(1024.0 * 1024.0 * 1024.0);
    }
    fail(FILE_ERROR, "The free space cannot be read on this device")
}

// ---- The native library ----

/// GList of glib/glist.h.
#[repr(C)]
struct GList {
    data: *mut c_void,
    next: *mut GList,
    prev: *mut GList,
}

/// AXStorage: opaque.
type AxStorage = *mut c_void;
type SubscriptionCallback = unsafe extern "C" fn(*mut c_char, *mut c_void, *mut GError);
type SetupCallback = unsafe extern "C" fn(AxStorage, *mut c_void, *mut GError);
type ReleaseCallback = unsafe extern "C" fn(*mut c_void, *mut GError);
/// GSourceFunc of glib/gmain.h.
type SourceFunc = unsafe extern "C" fn(*mut c_void) -> c_int;

// AXStorageStatusEventId.
const AVAILABLE_EVENT: c_uint = 0;
const EXITING_EVENT: c_uint = 1;
const WRITABLE_EVENT: c_uint = 2;
const FULL_EVENT: c_uint = 3;

/// Whether the app's folder on a storage is set up.
enum Setup {
    No,
    /// ax_storage_setup_async was called, its callback has not arrived yet.
    Pending,
    /// `storage` is the AXStorage pointer, kept as a number: it is only used on the GLib thread.
    Ready { storage: usize, path: PathBuf },
    Failed(u32, String),
}

struct Slot {
    /// The id as the library wants it. Kept for the host's lifetime, because the header does not
    /// say whether the library copies the ids it is given.
    id: CString,
    subscribed: bool,
    setup: Setup,
}

/// The opened library, the functions looked up in it and what is known about the storages. The
/// function pointers stay valid while the library is held, which is the host's lifetime.
struct Native {
    list: unsafe extern "C" fn(*mut *mut GError) -> *mut GList,
    subscribe: unsafe extern "C" fn(*mut c_char, SubscriptionCallback, *mut c_void, *mut *mut GError) -> c_uint,
    setup_async: unsafe extern "C" fn(*mut c_char, SetupCallback, *mut c_void, *mut *mut GError) -> c_int,
    release_async: unsafe extern "C" fn(AxStorage, ReleaseCallback, *mut c_void, *mut *mut GError) -> c_int,
    get_path: unsafe extern "C" fn(AxStorage, *mut *mut GError) -> *mut c_char,
    get_status: unsafe extern "C" fn(*mut c_char, c_uint, *mut *mut GError) -> c_int,
    g_idle_add: unsafe extern "C" fn(SourceFunc, *mut c_void) -> c_uint,
    g_list_free: unsafe extern "C" fn(*mut GList),
    /// Every storage seen so far, by id. Slots are never removed.
    slots: Mutex<BTreeMap<String, Slot>>,
    /// Signals a change of a slot's setup.
    changed: Condvar,
    /// Held by a call while it works in a folder, and by the release of a storage.
    busy: Mutex<()>,
    _library: libloading::Library,
}

/// The callbacks of the library reach the package through this.
static NATIVE: OnceLock<Native> = OnceLock::new();

/// A lock that a panic elsewhere cannot make unusable: callbacks must not panic.
fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

unsafe fn failure(error: *mut GError) -> StorageError {
    let (code, message) = glib::take_error(error);
    StorageError { code, message }
}

impl Native {
    /// Opens the library. The error names what was missing.
    fn open() -> Result<Native, String> {
        let g = glib::glib()?;
        unsafe {
            let library = glib::open("libaxstorage.so.1")?;
            Ok(Native {
                list: glib::symbol(&library, "ax_storage_list")?,
                subscribe: glib::symbol(&library, "ax_storage_subscribe")?,
                setup_async: glib::symbol(&library, "ax_storage_setup_async")?,
                release_async: glib::symbol(&library, "ax_storage_release_async")?,
                get_path: glib::symbol(&library, "ax_storage_get_path")?,
                get_status: glib::symbol(&library, "ax_storage_get_status")?,
                g_idle_add: glib::symbol(&g.library, "g_idle_add")?,
                g_list_free: glib::symbol(&g.library, "g_list_free")?,
                slots: Mutex::new(BTreeMap::new()),
                changed: Condvar::new(),
                busy: Mutex::new(()),
                _library: library,
            })
        }
    }

    /// Runs `job` on the GLib main loop thread and waits for its result, in steps, until the run
    /// has ended. A job that is still queued then runs anyway; its result is dropped.
    fn on_loop<T: Send + 'static>(&'static self, cancelled: &dyn Fn() -> bool, job: impl FnOnce(&'static Native) -> T + Send + 'static) -> Result<T, StorageError> {
        unsafe extern "C" fn run(data: *mut c_void) -> c_int {
            let job = Box::from_raw(data as *mut Box<dyn FnOnce() + Send>);
            job();
            0 // G_SOURCE_REMOVE: run once
        }
        let (tx, rx) = mpsc::channel();
        let job: Box<Box<dyn FnOnce() + Send>> = Box::new(Box::new(move || {
            let _ = tx.send(job(self));
        }));
        unsafe { (self.g_idle_add)(run, Box::into_raw(job).cast()) };
        loop {
            match rx.recv_timeout(STEP) {
                Ok(value) => return Ok(value),
                Err(mpsc::RecvTimeoutError::Timeout) if cancelled() => return fail(RUN_ENDED, "The run ended while waiting for the storage"),
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => return fail(FILE_ERROR, "The storage call was lost"),
            }
        }
    }

    // The functions below call the library and run on the GLib thread only. None of them holds a
    // lock while it is inside the library.

    /// The ids of the device's storages. Every string and the list are copied and freed.
    unsafe fn ids(&self) -> Result<Vec<String>, StorageError> {
        let mut error = std::ptr::null_mut();
        let list = (self.list)(&mut error);
        let mut ids = Vec::new();
        let mut node = list;
        while !node.is_null() {
            if !(*node).data.is_null() {
                ids.push(glib::take_string((*node).data.cast()));
            }
            node = (*node).next;
        }
        if !list.is_null() {
            (self.g_list_free)(list);
        }
        if !error.is_null() {
            return Err(failure(error));
        }
        Ok(ids)
    }

    /// Asks for the storages, remembers new ones and subscribes to their status changes.
    unsafe fn refresh(&self) -> Result<Vec<String>, StorageError> {
        let ids = self.ids()?;
        for id in &ids {
            let pointer = {
                let mut slots = lock(&self.slots);
                if !slots.contains_key(id) {
                    let Ok(c) = CString::new(id.as_str()) else { continue };
                    slots.insert(id.clone(), Slot { id: c, subscribed: false, setup: Setup::No });
                }
                let slot = &slots[id];
                if slot.subscribed {
                    continue;
                }
                // The CString's buffer does not move and the slot is never removed.
                slot.id.as_ptr() as *mut c_char
            };
            let mut error = std::ptr::null_mut();
            if (self.subscribe)(pointer, on_change, std::ptr::null_mut(), &mut error) == 0 {
                eprintln!("storage: cannot subscribe to {id}: {}", glib::take_error(error).1);
            } else if let Some(slot) = lock(&self.slots).get_mut(id) {
                slot.subscribed = true;
            }
        }
        Ok(ids)
    }

    /// The id of a known storage as the library wants it.
    fn pointer(&self, id: &str) -> Option<*mut c_char> {
        lock(&self.slots).get(id).map(|slot| slot.id.as_ptr() as *mut c_char)
    }

    unsafe fn status(&self, id: *mut c_char, event: c_uint) -> Result<bool, StorageError> {
        let mut error = std::ptr::null_mut();
        let on = (self.get_status)(id, event, &mut error) != 0;
        if !error.is_null() {
            return Err(failure(error));
        }
        Ok(on)
    }

    /// (available, writable, full, exiting) of a known storage.
    unsafe fn state(&self, id: &str) -> Result<(bool, bool, bool, bool), StorageError> {
        let Some(p) = self.pointer(id) else {
            return fail(NO_SUCH_STORAGE, format!("There is no storage named {id}"));
        };
        Ok((self.status(p, AVAILABLE_EVENT)?, self.status(p, WRITABLE_EVENT)?, self.status(p, FULL_EVENT)?, self.status(p, EXITING_EVENT)?))
    }

    unsafe fn disks(&self) -> Result<Vec<Disk>, StorageError> {
        let mut disks = Vec::new();
        for id in self.refresh()? {
            let (available, writable, full) = match self.state(&id) {
                Ok((available, writable, full, exiting)) => (available && !exiting, writable && !exiting, full),
                Err(e) => {
                    eprintln!("storage: no status of {id}: {}", e.message);
                    (false, false, false)
                }
            };
            disks.push(Disk { id, available, writable, full });
        }
        Ok(disks)
    }

    /// Checks that the storage can be used for `need` and starts its setup if it is not set up.
    /// The setup's result arrives in `on_setup`.
    unsafe fn prepare(&self, id: &str, need: Need) -> Result<(), StorageError> {
        if self.pointer(id).is_none() {
            self.refresh()?;
        }
        let Some(pointer) = self.pointer(id) else {
            return fail(NO_SUCH_STORAGE, format!("There is no storage named {id}"));
        };
        let (available, writable, full, exiting) = self.state(id)?;
        if !available || exiting {
            return fail(NOT_AVAILABLE, format!("{id} is not available"));
        }
        if need != Need::Read && !writable {
            return fail(NOT_WRITABLE, format!("{id} is not writable"));
        }
        if need == Need::Write && full {
            return fail(FULL, format!("{id} is full"));
        }
        {
            let mut slots = lock(&self.slots);
            let Some(slot) = slots.get_mut(id) else { return Ok(()) };
            match slot.setup {
                Setup::Ready { .. } | Setup::Pending => return Ok(()),
                Setup::No | Setup::Failed(..) => slot.setup = Setup::Pending,
            }
        }
        // The callback gets the id back as its user data and frees it.
        let data = Box::into_raw(Box::new(id.to_string()));
        let mut error = std::ptr::null_mut();
        if (self.setup_async)(pointer, on_setup, data.cast(), &mut error) == 0 {
            drop(Box::from_raw(data));
            self.set(id, Setup::No);
            return Err(failure(error));
        }
        Ok(())
    }

    fn set(&self, id: &str, setup: Setup) {
        if let Some(slot) = lock(&self.slots).get_mut(id) {
            slot.setup = setup;
        }
        self.changed.notify_all();
    }

    /// Releases a storage that is set up. Waits until a call that works in its folder is done.
    unsafe fn release(&self, id: &str) {
        let _busy = lock(&self.busy);
        let storage = {
            let mut slots = lock(&self.slots);
            let Some(slot) = slots.get_mut(id) else { return };
            let Setup::Ready { storage, .. } = slot.setup else { return };
            slot.setup = Setup::No;
            storage
        };
        self.changed.notify_all();
        self.release_now(id, storage as AxStorage);
    }

    unsafe fn release_now(&self, id: &str, storage: AxStorage) {
        let mut error = std::ptr::null_mut();
        if (self.release_async)(storage, on_release, std::ptr::null_mut(), &mut error) == 0 {
            eprintln!("storage: cannot release {id}: {}", glib::take_error(error).1);
        } else {
            eprintln!("storage: {id} is going away, released");
        }
    }
}

/// AXStorageSubscriptionCallback: something about a storage changed. The id is the library's, the
/// error is ours to free.
unsafe extern "C" fn on_change(storage_id: *mut c_char, _user_data: *mut c_void, error: *mut GError) {
    let Some(n) = NATIVE.get() else { return };
    if !error.is_null() {
        eprintln!("storage: status change with an error: {}", glib::take_error(error).1);
        return;
    }
    if storage_id.is_null() {
        return;
    }
    let id = CStr::from_ptr(storage_id).to_string_lossy().into_owned();
    // "Exiting" means the storage is about to go away and must not be used any more.
    if matches!(n.status(storage_id, EXITING_EVENT), Ok(true)) {
        n.release(&id);
    }
}

/// AXStorageSetupCallback: the result of ax_storage_setup_async. Either the storage or the error
/// is set; the error is ours to free, the user data is the id from `prepare`.
unsafe extern "C" fn on_setup(storage: AxStorage, user_data: *mut c_void, error: *mut GError) {
    if user_data.is_null() {
        return;
    }
    let id = *Box::from_raw(user_data as *mut String);
    let Some(n) = NATIVE.get() else { return };
    if !error.is_null() || storage.is_null() {
        let e = failure(error);
        eprintln!("storage: setup of {id} failed: {}", e.message);
        n.set(&id, Setup::Failed(e.code, e.message));
        return;
    }
    let mut error = std::ptr::null_mut();
    let path = (n.get_path)(storage, &mut error);
    if path.is_null() {
        let e = failure(error);
        n.release_now(&id, storage);
        n.set(&id, Setup::Failed(e.code, e.message));
        return;
    }
    let path = PathBuf::from(glib::take_string(path));
    // The storage may have started to go away while it was being set up.
    let exiting = match n.pointer(&id) {
        Some(p) => matches!(n.status(p, EXITING_EVENT), Ok(true)),
        None => false,
    };
    if exiting {
        n.release_now(&id, storage);
        n.set(&id, Setup::Failed(NOT_AVAILABLE, format!("{id} is not available")));
        return;
    }
    eprintln!("storage: {id} is set up in {}", path.display());
    n.set(&id, Setup::Ready { storage: storage as usize, path });
}

/// AXStorageReleaseCallback: the release is done. The error is ours to free.
unsafe extern "C" fn on_release(_user_data: *mut c_void, error: *mut GError) {
    if !error.is_null() {
        eprintln!("storage: release failed: {}", glib::take_error(error).1);
    }
}

/// The camera's storages.
struct Camera(&'static Native);

impl Storages for Camera {
    fn disks(&self, cancelled: &dyn Fn() -> bool) -> Result<Vec<Disk>, StorageError> {
        self.0.on_loop(cancelled, |n| unsafe { n.disks() })?
    }

    fn folder(&self, id: &str, need: Need, cancelled: &dyn Fn() -> bool) -> Result<Folder<'_>, StorageError> {
        let n = self.0;
        let name = id.to_string();
        n.on_loop(cancelled, move |n| unsafe { n.prepare(&name, need) })??;
        // The setup is under way or done: wait for the callback's answer.
        let ready = |slots: &BTreeMap<String, Slot>| match slots.get(id).map(|slot| &slot.setup) {
            Some(Setup::Ready { path, .. }) => Some(path.clone()),
            _ => None,
        };
        let mut slots = lock(&n.slots);
        loop {
            match slots.get_mut(id).map(|slot| &mut slot.setup) {
                Some(Setup::Ready { .. }) => break,
                Some(Setup::Pending) => {}
                Some(setup @ Setup::Failed(..)) => {
                    let Setup::Failed(code, message) = std::mem::replace(setup, Setup::No) else { unreachable!() };
                    return fail(code, message);
                }
                Some(Setup::No) | None => return fail(NOT_AVAILABLE, format!("{id} is not available")),
            }
            if cancelled() {
                return fail(RUN_ENDED, "The run ended while waiting for the storage");
            }
            slots = n.changed.wait_timeout(slots, STEP).unwrap_or_else(|e| e.into_inner()).0;
        }
        drop(slots);
        // From here on the storage is not released until the call is done. It may have been
        // released just before, so look once more.
        let busy = lock(&n.busy);
        match ready(&lock(&n.slots)) {
            Some(path) => Ok(Folder { path, _busy: Some(busy) }),
            None => fail(NOT_AVAILABLE, format!("{id} is not available")),
        }
    }
}

// ---- The stand-in for work on a PC (`--dev`) ----

/// One storage, "SD_DISK", in a folder of the temp directory, and a "NetworkShare" that is not
/// connected.
struct Fake(PathBuf);

impl Fake {
    fn new() -> Result<Fake, String> {
        let path = std::env::temp_dir().join("microservices-storage");
        std::fs::create_dir_all(&path).map_err(|e| format!("{}: {e}", path.display()))?;
        Ok(Fake(path))
    }
}

impl Storages for Fake {
    fn disks(&self, _cancelled: &dyn Fn() -> bool) -> Result<Vec<Disk>, StorageError> {
        Ok(vec![
            Disk { id: "SD_DISK".into(), available: true, writable: true, full: false },
            Disk { id: "NetworkShare".into(), available: false, writable: false, full: false },
        ])
    }

    fn folder(&self, id: &str, _need: Need, _cancelled: &dyn Fn() -> bool) -> Result<Folder<'_>, StorageError> {
        match id {
            "SD_DISK" => Ok(Folder { path: self.0.clone(), _busy: None }),
            "NetworkShare" => fail(NOT_AVAILABLE, "NetworkShare is not available"),
            _ => fail(NO_SUCH_STORAGE, format!("There is no storage named {id}")),
        }
    }
}

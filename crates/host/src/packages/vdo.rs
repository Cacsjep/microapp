//! The vdo package, native side: the camera's video through the VDO library (libvdostream.so.1).
//! Signatures, enum values and ownership rules are from vdo-channel.h, vdo-stream.h, vdo-buffer.h,
//! vdo-frame.h, vdo-map.h, vdo-types.h and vdo-error.h, ACAP Native SDK 12.5.0. The library is
//! opened at start (dlopen), never linked.
//!
//! How VDO works: channels, streams, maps and buffers are GObjects. A function that returns one
//! hands over a reference that is released with g_object_unref (a buffer of a stream with
//! vdo_stream_buffer_unref). A stream is made from a map of settings, started, and then gives
//! one buffer per picture; with "socket.blocking" false, vdo_stream_get_buffer answers
//! VDO_ERROR_NO_DATA instead of waiting, and the stream's file descriptor tells when a buffer is
//! there. There are no callbacks, so the GLib main loop is not needed.
//!
//! Scripts handle text, not bytes, so no picture data ever reaches a script:
//!
//! - A snapshot is one JPEG picture, encoded by the camera. The host starts a JPEG stream, takes
//!   its first picture, ends the stream and saves the bytes as a file: in the user's files
//!   (through `files::Files`, with all its checks) or on a storage (through the storage package).
//! - `frame` and `grid` look at a small grey picture (YUV, only the brightness plane) and return
//!   numbers. For that a run keeps one small stream of a few pictures per second (`Session`, a
//!   field of the run's `State`). It is opened by the first call, closed after a few seconds
//!   without a call and when the run ends, however it ends.
//!
//! A stream costs the camera scaler, encoder and memory resources, so a run has at most that one
//! kept stream, plus one JPEG stream for the length of a `snapshot` call. Snapshots are spaced a
//! second apart: each one starts and ends a stream and writes a file, in the user's files to the
//! camera's flash memory.

use crate::bindings::host::vdo::video as wit;
use crate::files::{self, Files};
use crate::glib::{self, GError};
use crate::packages::storage;
use crate::run::State;
use std::ffi::{c_char, c_int, c_uint, c_void, CStr, CString};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Largest snapshot in pixels (3840 x 2160). The file limit of 4 MB applies as well.
const MAX_PIXELS: u64 = 3840 * 2160;
/// Most cells of a grid in each direction.
const MAX_CELLS: u32 = 32;
/// The small picture that `frame` and `grid` look at is at least this wide, when the channel
/// offers such a size.
const LOOK_WIDTH: u32 = 240;
/// Pictures per second of the small stream.
const LOOK_RATE: f64 = 5.0;
/// Most brightness values that are copied out of one picture; a larger picture is sampled.
const LOOK_PIXELS: usize = 200_000;
/// The small stream is closed when no call has used it for this long.
const IDLE: Duration = Duration::from_secs(5);
/// How long a call waits for a picture.
const FRAME_WAIT: Duration = Duration::from_secs(5);
/// Shortest time from one snapshot of a run to the next. A call that comes sooner waits.
const SNAPSHOT_GAP: Duration = Duration::from_secs(1);
/// A waiting call looks this often whether the run has ended, in milliseconds.
const STEP_MS: c_int = 100;
/// Most waiting pictures that are skipped to reach the newest one.
const SKIP: usize = 64;
/// A picture older than this, in milliseconds, has waited while the script did something else:
/// the call then takes the next one. One and a half picture intervals of the small stream.
const STALE_MS: f64 = 1500.0 / LOOK_RATE;
/// Most picture sizes listed for one channel.
const MAX_RESOLUTIONS: usize = 100;

// Error codes of this package; 1 to 21 are the library's (vdo-error.h).
const E_UNAVAILABLE: u32 = 100;
const E_ARGUMENT: u32 = 101;
const E_NAME: u32 = 102;
const E_LIMIT: u32 = 103;
const E_FILE: u32 = 104;
const E_STORAGE: u32 = 105;
const E_TIMEOUT: u32 = 106;
const E_RUN_ENDED: u32 = 107;
const E_PICTURE: u32 = 108;

// vdo-types.h: VdoFormat, VdoFrameType, VdoBufferStrategy. vdo-error.h: VDO_ERROR_NO_DATA.
const VDO_FORMAT_JPEG: u32 = 2;
const VDO_FORMAT_YUV: u32 = 3;
const VDO_FRAME_TYPE_JPEG: c_int = 16;
const VDO_FRAME_TYPE_YUV: c_int = 17;
const VDO_BUFFER_STRATEGY_INFINITE: u32 = 4;
const VDO_ERROR_NO_DATA: u32 = 13;

pub struct VdoError {
    pub code: u32,
    pub message: String,
}

fn fail<T>(code: u32, message: impl Into<String>) -> Result<T, VdoError> {
    Err(VdoError { code, message: message.into() })
}

pub struct Channel {
    pub id: u32,
    pub name: String,
    pub framerate: f64,
    pub rotation: u32,
    /// (width, height), largest first.
    pub resolutions: Vec<(u32, u32)>,
}

/// What is known about one picture besides its content.
#[derive(Clone, Copy)]
pub struct Facts {
    /// Bytes of picture data.
    pub size: u32,
    /// VdoFrameType.
    pub kind: c_int,
    pub sequence: u32,
    /// Milliseconds since 1970.
    pub time: f64,
}

pub struct Jpeg {
    pub bytes: Vec<u8>,
    pub facts: Facts,
}

/// The brightness values of one picture, copied out of the camera's buffer.
pub struct Luma {
    /// Size of the picture the camera sent.
    pub width: u32,
    pub height: u32,
    /// `pixels` holds `columns` x `rows` values, row by row: every pixel of a small picture, or
    /// evenly spread samples of a larger one.
    pub columns: usize,
    pub rows: usize,
    pub pixels: Vec<u8>,
    pub facts: Facts,
}

pub trait Video: Send + Sync {
    fn channels(&self) -> Result<Vec<Channel>, VdoError>;
    /// One JPEG picture of the channel. Width and height 0: the camera chooses the size. Starts
    /// a stream and ends it; waits for the picture at most until `cancelled` turns true.
    fn jpeg(&self, channel: u32, width: u32, height: u32, cancelled: &dyn Fn() -> bool) -> Result<Jpeg, VdoError>;
    /// Starts the small grey stream of a channel. Dropping the source ends the stream.
    fn look(&self, channel: u32) -> Result<Box<dyn Source>, VdoError>;
}

pub trait Source: Send {
    /// The newest picture of the stream; waits for one at most until `cancelled` turns true.
    fn luma(&mut self, cancelled: &dyn Fn() -> bool) -> Result<Luma, VdoError>;
}

pub struct Service {
    video: Box<dyn Video>,
    /// The user's files, where snapshots are saved.
    files: Arc<Files>,
}

/// What a run holds of this package.
pub type Handle = Arc<Service>;

/// Opens the package: the camera's library, or a stand-in with one channel and a drawn picture
/// for work on a PC. `files_root` is the folder of the user's files (see files.rs).
pub fn open(dev: bool, files: Arc<Files>) -> Result<Handle, String> {
    let video: Box<dyn Video> = if dev {
        Box::new(Fake)
    } else {
        glib::glib()?;
        if LIB.set(Lib::open()?).is_err() {
            return Err("the vdo package was opened twice".into());
        }
        Box::new(Camera(LIB.get().expect("set above")))
    };
    Ok(Arc::new(Service { video, files }))
}

// ---- What a run holds: the small stream ----

/// The small stream of a run, if one is open. A field of the run's `State`: when the run ends,
/// however it ends, the state is dropped and the stream is closed. A watcher thread closes it
/// earlier when the script has not used it for `IDLE`.
#[derive(Default)]
pub struct Session {
    look: Arc<Mutex<Option<Look>>>,
    opened: u64,
    /// When this run took its last snapshot.
    snapshot: Option<Instant>,
}

struct Look {
    /// Which opening of this run it is, so that a watcher only closes its own stream.
    id: u64,
    channel: u32,
    source: Box<dyn Source>,
    used: Instant,
}

impl Drop for Session {
    fn drop(&mut self) {
        // Dropping the source stops and releases the stream.
        lock(&self.look).take();
    }
}

/// A lock that a panic elsewhere cannot make unusable.
fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Closes the stream `id` once it has been unused for `IDLE`. Ends when that stream is gone.
fn watch(look: Arc<Mutex<Option<Look>>>, id: u64) -> std::io::Result<()> {
    std::thread::Builder::new()
        .name("vdo-idle".into())
        .spawn(move || loop {
            std::thread::sleep(Duration::from_millis(500));
            let mut guard = lock(&look);
            match guard.as_ref() {
                Some(l) if l.id == id && l.used.elapsed() < IDLE => {}
                Some(l) if l.id == id => {
                    guard.take();
                    return;
                }
                _ => return,
            }
        })
        .map(|_| ())
}

// ---- The script-facing functions (the WIT interface), on the state of a run ----

fn wit_error(e: VdoError) -> wit::Error {
    wit::Error { code: e.code, message: e.message }
}

fn handle(state: &State) -> Result<Handle, wit::Error> {
    state.packages.vdo.clone().ok_or_else(|| wit::Error { code: E_UNAVAILABLE, message: "vdo is not available on this device".into() })
}

fn kind(kind: c_int) -> &'static str {
    match kind {
        VDO_FRAME_TYPE_JPEG => "jpeg",
        VDO_FRAME_TYPE_YUV => "yuv",
        _ => "other",
    }
}

/// Checks the size a script asks for. Both 0 means that the camera chooses.
fn check_size(width: u32, height: u32) -> Result<(), VdoError> {
    if (width == 0) != (height == 0) {
        return fail(E_ARGUMENT, "Give both width and height, or 0 for both");
    }
    if width as u64 * height as u64 > MAX_PIXELS {
        return fail(E_ARGUMENT, "The picture is too large: 3840 x 2160 pixels at most");
    }
    Ok(())
}

/// Takes the snapshot and checks that it is a JPEG picture that fits in a file. `last` is when
/// the run took its last one: the next is not taken before `SNAPSHOT_GAP` has passed.
fn take(service: &Service, last: &mut Option<Instant>, channel: u32, width: u32, height: u32, cancelled: &dyn Fn() -> bool) -> Result<(Jpeg, u32, u32), VdoError> {
    while let Some(left) = last.and_then(|at| SNAPSHOT_GAP.checked_sub(at.elapsed())) {
        if cancelled() {
            return fail(E_RUN_ENDED, "The run ended while waiting for a picture");
        }
        std::thread::sleep(left.min(Duration::from_millis(50)));
    }
    *last = Some(Instant::now());
    let jpeg = service.video.jpeg(channel, width, height, cancelled)?;
    if jpeg.bytes.len() > files::MAX_FILE {
        return fail(E_LIMIT, "The picture is larger than 4 MB, ask for a smaller size");
    }
    let Some((w, h)) = jpeg_size(&jpeg.bytes) else {
        return fail(E_PICTURE, "The camera did not send a JPEG picture");
    };
    Ok((jpeg, w, h))
}

fn picture(name: String, jpeg: &Jpeg, width: u32, height: u32) -> wit::Picture {
    wit::Picture { name, size: jpeg.bytes.len() as u32, width, height, type_: kind(jpeg.facts.kind).into(), sequence: jpeg.facts.sequence, time: jpeg.facts.time }
}

/// The newest small picture of the channel for this run. Opens the run's stream when there is
/// none, or one of another channel.
fn luma(state: &mut State, channel: u32) -> Result<Luma, wit::Error> {
    let service = handle(state)?;
    let shared = state.vdo.look.clone();
    state.vdo.opened += 1;
    let id = state.vdo.opened;
    let cancelled = || state.cancelled();
    let mut guard = lock(&shared);
    if guard.as_ref().is_some_and(|l| l.channel != channel) {
        guard.take();
    }
    let mut keep = true;
    if guard.is_none() {
        let source = service.video.look(channel).map_err(wit_error)?;
        *guard = Some(Look { id, channel, source, used: Instant::now() });
        // Without its watcher the stream would stay open while the script sleeps: then it only lives for this call.
        keep = watch(shared.clone(), id).is_ok();
    }
    let look = guard.as_mut().expect("opened above");
    let result = look.source.luma(&cancelled);
    look.used = Instant::now();
    // A stream that failed must be made anew (vdo-stream.h, vdo_stream_get_buffer).
    if result.is_err() || !keep {
        guard.take();
    }
    result.map_err(wit_error)
}

impl wit::Host for State {
    fn channels(&mut self) -> Result<Vec<wit::Channel>, wit::Error> {
        let list = handle(self)?.video.channels().map_err(wit_error)?;
        Ok(list
            .into_iter()
            .map(|c| {
                let (width, height) = c.resolutions.first().copied().unwrap_or((0, 0));
                let resolutions = c.resolutions.into_iter().map(|(width, height)| wit::Size { width, height }).collect();
                wit::Channel { id: c.id, name: c.name, width, height, framerate: c.framerate, rotation: c.rotation, resolutions }
            })
            .collect())
    }

    fn snapshot(&mut self, channel: u32, width: u32, height: u32, name: String) -> Result<wit::Picture, wit::Error> {
        let service = handle(self)?;
        check_size(width, height).map_err(wit_error)?;
        // The name is checked before the camera is asked for a picture. Like the files package, a
        // script writes only under data/, and a snapshot is a picture: it cannot replace a script.
        let lower = name.to_ascii_lowercase();
        if !name.starts_with("data/") || !(lower.ends_with(".jpg") || lower.ends_with(".jpeg")) {
            return Err(wit_error(VdoError { code: E_NAME, message: "A snapshot is saved under data/ with a name that ends in .jpg, for example \"data/door.jpg\"".into() }));
        }
        service.files.check(&name).map_err(file_error)?;
        let mut last = self.vdo.snapshot;
        let taken = take(&service, &mut last, channel, width, height, &|| self.cancelled());
        self.vdo.snapshot = last;
        let (jpeg, w, h) = taken.map_err(wit_error)?;
        service.files.write(&name, &jpeg.bytes).map_err(file_error)?;
        Ok(picture(name, &jpeg, w, h))
    }

    fn snapshot_to(&mut self, disk: String, channel: u32, width: u32, height: u32, name: String) -> Result<wit::Picture, wit::Error> {
        let service = handle(self)?;
        check_size(width, height).map_err(wit_error)?;
        let Some(storages) = self.packages.storage.clone() else {
            return Err(wit_error(VdoError { code: E_STORAGE, message: "storage is not available on this device".into() }));
        };
        let mut last = self.vdo.snapshot;
        let saved = (|| {
            let cancelled = || self.cancelled();
            // The storage is checked first and let go again: waiting for the picture can take
            // seconds, and other runs must be able to use the storage meanwhile.
            drop(storages.folder(&disk, storage::Need::Write, &cancelled).map_err(storage_error)?);
            let (jpeg, w, h) = take(&service, &mut last, channel, width, height, &cancelled).map_err(wit_error)?;
            let folder = storages.folder(&disk, storage::Need::Write, &cancelled).map_err(storage_error)?;
            storage::write(&folder.path, &name, &jpeg.bytes, false).map_err(storage_error)?;
            Ok((jpeg, w, h))
        })();
        self.vdo.snapshot = last;
        let (jpeg, w, h) = saved?;
        Ok(picture(name, &jpeg, w, h))
    }

    fn frame(&mut self, channel: u32) -> Result<wit::FrameInfo, wit::Error> {
        let luma = luma(self, channel)?;
        let sum: u64 = luma.pixels.iter().map(|&p| p as u64).sum();
        let brightness = if luma.pixels.is_empty() { 0.0 } else { (sum as f64 / luma.pixels.len() as f64 * 10.0).round() / 10.0 };
        Ok(wit::FrameInfo { width: luma.width, height: luma.height, size: luma.facts.size, type_: kind(luma.facts.kind).into(), sequence: luma.facts.sequence, time: luma.facts.time, brightness })
    }

    fn grid(&mut self, channel: u32, columns: u32, rows: u32) -> Result<Vec<u32>, wit::Error> {
        if !(1..=MAX_CELLS).contains(&columns) || !(1..=MAX_CELLS).contains(&rows) {
            return Err(wit_error(VdoError { code: E_ARGUMENT, message: "A grid has 1 to 32 columns and 1 to 32 rows".into() }));
        }
        let luma = luma(self, channel)?;
        Ok(cells(&luma, columns as usize, rows as usize))
    }
}

/// The average brightness of every cell of a grid over the picture, row by row.
fn cells(luma: &Luma, columns: usize, rows: usize) -> Vec<u32> {
    let mut out = Vec::with_capacity(columns * rows);
    if luma.columns == 0 || luma.rows == 0 || luma.pixels.len() < luma.columns * luma.rows {
        out.resize(columns * rows, 0);
        return out;
    }
    // The pixels of cell `i` of `count` along a side of `length` pixels: at least one.
    let span = |i: usize, count: usize, length: usize| {
        let from = (i * length / count).min(length - 1);
        let to = ((i + 1) * length / count).clamp(from + 1, length);
        from..to
    };
    for r in 0..rows {
        let ys = span(r, rows, luma.rows);
        for c in 0..columns {
            let xs = span(c, columns, luma.columns);
            let mut sum = 0u64;
            for y in ys.clone() {
                let row = &luma.pixels[y * luma.columns..(y + 1) * luma.columns];
                sum += row[xs.clone()].iter().map(|&p| p as u64).sum::<u64>();
            }
            let count = (ys.len() * xs.len()) as u64;
            out.push(((sum + count / 2) / count) as u32);
        }
    }
    out
}

/// A failure of the user's files (status of the editor's API and sentence) as an error of this package.
fn file_error(e: files::Failure) -> wit::Error {
    let code = match e.0 {
        400 => E_NAME,
        413 => E_LIMIT,
        _ => E_FILE,
    };
    wit::Error { code, message: e.1 }
}

/// A failure of the storage package (its codes are in storage.wit) as an error of this package.
fn storage_error(e: storage::StorageError) -> wit::Error {
    let code = match e.code {
        104 => E_NAME,
        105 => E_LIMIT,
        106 | 107 => E_FILE,
        108 => E_RUN_ENDED,
        _ => E_STORAGE,
    };
    wit::Error { code, message: e.message }
}

/// Width and height of a JPEG picture, from its frame header. `None` when the bytes are not a
/// JPEG picture. Reads only inside `bytes`.
fn jpeg_size(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.len() < 4 || bytes[0] != 0xff || bytes[1] != 0xd8 {
        return None;
    }
    let mut at = 2;
    while at + 4 <= bytes.len() {
        if bytes[at] != 0xff {
            return None;
        }
        let marker = bytes[at + 1];
        match marker {
            // Fill bytes before a marker.
            0xff => at += 1,
            // Markers without a length.
            0x01 | 0xd0..=0xd8 => at += 2,
            // Start of frame (all kinds; 0xc4, 0xc8 and 0xcc are other segments): precision,
            // height, width follow the length.
            0xc0..=0xcf if !matches!(marker, 0xc4 | 0xc8 | 0xcc) => {
                let b = bytes.get(at + 5..at + 9)?;
                let (height, width) = (u16::from_be_bytes([b[0], b[1]]) as u32, u16::from_be_bytes([b[2], b[3]]) as u32);
                return (width > 0 && height > 0).then_some((width, height));
            }
            // Start of scan or end of image before any frame header.
            0xda | 0xd9 => return None,
            _ => at += 2 + u16::from_be_bytes([bytes[at + 2], bytes[at + 3]]) as usize,
        }
    }
    None
}

fn now_ms() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as f64).unwrap_or(0.0)
}

// ---- The native library ----

/// GList of glib/glist.h.
#[repr(C)]
struct GList {
    data: *mut c_void,
    next: *mut GList,
    prev: *mut GList,
}

/// VdoChannel, VdoStream, VdoMap, VdoBuffer, VdoFrame: opaque GObjects.
type Object = *mut c_void;
type Errors = *mut *mut GError;

/// The opened library and the functions looked up in it. The function pointers stay valid while
/// the libraries are held, which is the host's lifetime.
struct Lib {
    // vdo-channel.h
    channel_get: unsafe extern "C" fn(c_uint, Errors) -> Object,
    channel_get_all: unsafe extern "C" fn(Errors) -> *mut GList,
    channel_get_id: unsafe extern "C" fn(Object) -> c_uint,
    channel_get_info: unsafe extern "C" fn(Object, Errors) -> Object,
    channel_get_settings: unsafe extern "C" fn(Object, Errors) -> Object,
    /// Returns a VdoResolutionSet, to be freed with g_free.
    channel_get_resolutions: unsafe extern "C" fn(Object, Object, Errors) -> *mut c_void,
    // vdo-map.h
    map_new: unsafe extern "C" fn() -> Object,
    map_set_uint32: unsafe extern "C" fn(Object, *const c_char, u32),
    map_set_double: unsafe extern "C" fn(Object, *const c_char, f64),
    map_set_boolean: unsafe extern "C" fn(Object, *const c_char, c_int),
    map_set_string: unsafe extern "C" fn(Object, *const c_char, *const c_char),
    map_get_uint32: unsafe extern "C" fn(Object, *const c_char, u32) -> u32,
    map_get_double: unsafe extern "C" fn(Object, *const c_char, f64) -> f64,
    map_get_boolean: unsafe extern "C" fn(Object, *const c_char, c_int) -> c_int,
    /// The text belongs to the map. The third parameter may be null (no length wanted).
    map_get_string: unsafe extern "C" fn(Object, *const c_char, *mut usize, *const c_char) -> *const c_char,
    // vdo-stream.h
    /// The second parameter is a VdoBufferFinalizer, which this package does not use.
    stream_new: unsafe extern "C" fn(Object, *const c_void, Errors) -> Object,
    stream_get_info: unsafe extern "C" fn(Object, Errors) -> Object,
    stream_get_fd: unsafe extern "C" fn(Object, Errors) -> c_int,
    stream_start: unsafe extern "C" fn(Object, Errors) -> c_int,
    stream_stop: unsafe extern "C" fn(Object),
    stream_get_buffer: unsafe extern "C" fn(Object, Errors) -> Object,
    stream_buffer_unref: unsafe extern "C" fn(Object, *mut Object, Errors) -> c_int,
    // vdo-buffer.h, vdo-frame.h
    buffer_get_data: unsafe extern "C" fn(Object) -> *mut c_void,
    buffer_get_frame: unsafe extern "C" fn(Object) -> Object,
    frame_get_frame_type: unsafe extern "C" fn(Object) -> c_int,
    frame_get_sequence_nbr: unsafe extern "C" fn(Object) -> c_uint,
    frame_get_custom_timestamp: unsafe extern "C" fn(Object) -> i64,
    frame_get_size: unsafe extern "C" fn(Object) -> usize,
    // GObject and GLib
    g_object_unref: unsafe extern "C" fn(*mut c_void),
    g_list_free: unsafe extern "C" fn(*mut GList),
    _vdo: libloading::Library,
    _gobject: libloading::Library,
}

static LIB: OnceLock<Lib> = OnceLock::new();

unsafe fn failure(error: *mut GError) -> VdoError {
    let (code, message) = glib::take_error(error);
    VdoError { code, message }
}

impl Lib {
    /// Opens the libraries. The error names what was missing.
    fn open() -> Result<Lib, String> {
        let g = glib::glib()?;
        unsafe {
            let gobject = glib::open("libgobject-2.0.so.0")?;
            let vdo = glib::open("libvdostream.so.1")?;
            Ok(Lib {
                channel_get: glib::symbol(&vdo, "vdo_channel_get")?,
                channel_get_all: glib::symbol(&vdo, "vdo_channel_get_all")?,
                channel_get_id: glib::symbol(&vdo, "vdo_channel_get_id")?,
                channel_get_info: glib::symbol(&vdo, "vdo_channel_get_info")?,
                channel_get_settings: glib::symbol(&vdo, "vdo_channel_get_settings")?,
                channel_get_resolutions: glib::symbol(&vdo, "vdo_channel_get_resolutions")?,
                map_new: glib::symbol(&vdo, "vdo_map_new")?,
                map_set_uint32: glib::symbol(&vdo, "vdo_map_set_uint32")?,
                map_set_double: glib::symbol(&vdo, "vdo_map_set_double")?,
                map_set_boolean: glib::symbol(&vdo, "vdo_map_set_boolean")?,
                map_set_string: glib::symbol(&vdo, "vdo_map_set_string")?,
                map_get_uint32: glib::symbol(&vdo, "vdo_map_get_uint32")?,
                map_get_double: glib::symbol(&vdo, "vdo_map_get_double")?,
                map_get_boolean: glib::symbol(&vdo, "vdo_map_get_boolean")?,
                map_get_string: glib::symbol(&vdo, "vdo_map_get_string")?,
                stream_new: glib::symbol(&vdo, "vdo_stream_new")?,
                stream_get_info: glib::symbol(&vdo, "vdo_stream_get_info")?,
                stream_get_fd: glib::symbol(&vdo, "vdo_stream_get_fd")?,
                stream_start: glib::symbol(&vdo, "vdo_stream_start")?,
                stream_stop: glib::symbol(&vdo, "vdo_stream_stop")?,
                stream_get_buffer: glib::symbol(&vdo, "vdo_stream_get_buffer")?,
                stream_buffer_unref: glib::symbol(&vdo, "vdo_stream_buffer_unref")?,
                buffer_get_data: glib::symbol(&vdo, "vdo_buffer_get_data")?,
                buffer_get_frame: glib::symbol(&vdo, "vdo_buffer_get_frame")?,
                frame_get_frame_type: glib::symbol(&vdo, "vdo_frame_get_frame_type")?,
                frame_get_sequence_nbr: glib::symbol(&vdo, "vdo_frame_get_sequence_nbr")?,
                frame_get_custom_timestamp: glib::symbol(&vdo, "vdo_frame_get_custom_timestamp")?,
                frame_get_size: glib::symbol(&vdo, "vdo_frame_get_size")?,
                g_object_unref: glib::symbol(&gobject, "g_object_unref")?,
                g_list_free: glib::symbol(&g.library, "g_list_free")?,
                _vdo: vdo,
                _gobject: gobject,
            })
        }
    }
}

/// A GObject this code owns one reference of (a channel, a map), released when dropped.
struct Owned(&'static Lib, Object);

impl Drop for Owned {
    fn drop(&mut self) {
        if !self.1.is_null() {
            unsafe { (self.0.g_object_unref)(self.1) };
        }
    }
}

/// A VdoMap of settings in the making. Keys are literals without NUL.
struct Map(Owned);

impl Map {
    fn new(lib: &'static Lib) -> Map {
        Map(Owned(lib, unsafe { (lib.map_new)() }))
    }
    fn key(name: &str) -> CString {
        CString::new(name).unwrap_or_default()
    }
    fn uint(&self, name: &str, value: u32) {
        unsafe { (self.0 .0.map_set_uint32)(self.0 .1, Map::key(name).as_ptr(), value) }
    }
    fn double(&self, name: &str, value: f64) {
        unsafe { (self.0 .0.map_set_double)(self.0 .1, Map::key(name).as_ptr(), value) }
    }
    fn flag(&self, name: &str, value: bool) {
        unsafe { (self.0 .0.map_set_boolean)(self.0 .1, Map::key(name).as_ptr(), value as c_int) }
    }
    fn text(&self, name: &str, value: &str) {
        unsafe { (self.0 .0.map_set_string)(self.0 .1, Map::key(name).as_ptr(), Map::key(value).as_ptr()) }
    }
}

/// True when the descriptor has something to read within `ms` milliseconds. Without a
/// descriptor it only waits a moment and says yes: the caller then simply asks the library.
#[cfg(unix)]
fn readable(fd: c_int, ms: c_int) -> bool {
    /// struct pollfd of poll.h.
    #[repr(C)]
    struct PollFd {
        fd: c_int,
        events: i16,
        revents: i16,
    }
    const POLLIN: i16 = 1;
    extern "C" {
        // poll.h, part of libc.
        fn poll(fds: *mut PollFd, count: std::ffi::c_ulong, timeout: c_int) -> c_int;
    }
    if fd < 0 {
        std::thread::sleep(Duration::from_millis(ms.clamp(0, 20) as u64));
        return true;
    }
    let mut p = PollFd { fd, events: POLLIN, revents: 0 };
    unsafe { poll(&mut p, 1, ms) > 0 }
}

/// The library only exists on the camera; elsewhere this is never reached.
#[cfg(not(unix))]
fn readable(_fd: c_int, ms: c_int) -> bool {
    std::thread::sleep(Duration::from_millis(ms.clamp(0, 20) as u64));
    true
}

/// A started stream. Dropping it stops the stream and releases it.
struct Stream {
    lib: &'static Lib,
    stream: Object,
    /// The connection to the video service, for waiting; -1 when the library gave none.
    fd: c_int,
}

// The stream is used by one thread at a time: the run's, or the watcher that closes it (behind
// the mutex of `Session`).
unsafe impl Send for Stream {}

/// One picture of a stream, given back to the stream when dropped.
struct Buffer<'a> {
    stream: &'a Stream,
    buffer: Object,
}

impl Drop for Buffer<'_> {
    fn drop(&mut self) {
        let mut error = std::ptr::null_mut();
        unsafe {
            if (self.stream.lib.stream_buffer_unref)(self.stream.stream, &mut self.buffer, &mut error) == 0 && !error.is_null() {
                glib::take_error(error);
            }
        }
    }
}

impl Stream {
    /// Makes a stream from the settings and starts it. Pictures are fetched without blocking.
    fn start(lib: &'static Lib, settings: &Map) -> Result<Stream, VdoError> {
        settings.flag("socket.blocking", false);
        unsafe {
            let mut error = std::ptr::null_mut();
            let stream = (lib.stream_new)(settings.0 .1, std::ptr::null(), &mut error);
            if stream.is_null() {
                return Err(failure(error));
            }
            let mut fd_error = std::ptr::null_mut();
            let fd = (lib.stream_get_fd)(stream, &mut fd_error);
            if !fd_error.is_null() {
                glib::take_error(fd_error);
            }
            // From here on dropping `stream` releases it.
            let stream = Stream { lib, stream, fd };
            if (lib.stream_start)(stream.stream, &mut error) == 0 {
                return Err(failure(error));
            }
            Ok(stream)
        }
    }

    /// What the stream says about itself (vdo_stream_get_info).
    fn info(&self) -> Result<Owned, VdoError> {
        let mut error = std::ptr::null_mut();
        let info = unsafe { (self.lib.stream_get_info)(self.stream, &mut error) };
        if info.is_null() {
            return Err(unsafe { failure(error) });
        }
        Ok(Owned(self.lib, info))
    }

    /// Asks once for a picture. `None` when there is none right now.
    fn poll(&self) -> Result<Option<Buffer<'_>>, VdoError> {
        let mut error = std::ptr::null_mut();
        let buffer = unsafe { (self.lib.stream_get_buffer)(self.stream, &mut error) };
        if !buffer.is_null() {
            return Ok(Some(Buffer { stream: self, buffer }));
        }
        let e = unsafe { failure(error) };
        if e.code == VDO_ERROR_NO_DATA {
            return Ok(None);
        }
        Err(e)
    }

    /// Waits for the next picture in short steps, at most `FRAME_WAIT` and until the run ends.
    fn next(&self, cancelled: &dyn Fn() -> bool) -> Result<Buffer<'_>, VdoError> {
        let end = Instant::now() + FRAME_WAIT;
        loop {
            if cancelled() {
                return fail(E_RUN_ENDED, "The run ended while waiting for a picture");
            }
            if readable(self.fd, STEP_MS) {
                if let Some(buffer) = self.poll()? {
                    return Ok(buffer);
                }
                // Readable, but not a whole picture yet.
                std::thread::sleep(Duration::from_millis(5));
            }
            if Instant::now() >= end {
                return fail(E_TIMEOUT, "No picture arrived within 5 seconds");
            }
        }
    }

    /// The newest picture: waits for one, then skips those that are waiting behind it.
    fn newest(&self, cancelled: &dyn Fn() -> bool) -> Result<Buffer<'_>, VdoError> {
        let mut buffer = self.next(cancelled)?;
        for _ in 0..SKIP {
            if !readable(self.fd, 0) {
                break;
            }
            match self.poll()? {
                Some(newer) => buffer = newer,
                None => break,
            }
        }
        Ok(buffer)
    }

    /// The facts of a picture and where its data is. The data is valid while the buffer is.
    fn read(&self, buffer: &Buffer<'_>) -> Result<(Facts, *const u8, usize), VdoError> {
        let lib = self.lib;
        unsafe {
            let frame = (lib.buffer_get_frame)(buffer.buffer);
            let data = (lib.buffer_get_data)(buffer.buffer) as *const u8;
            if frame.is_null() || data.is_null() {
                return fail(E_PICTURE, "The camera sent a picture without data");
            }
            let size = (lib.frame_get_size)(frame);
            // The default custom timestamp is the time of day in microseconds (vdo-frame.h).
            let stamp = (lib.frame_get_custom_timestamp)(frame);
            let time = if stamp > 0 { (stamp / 1000) as f64 } else { now_ms() };
            let facts = Facts { size: size.min(u32::MAX as usize) as u32, kind: (lib.frame_get_frame_type)(frame), sequence: (lib.frame_get_sequence_nbr)(frame), time };
            Ok((facts, data, size))
        }
    }
}

impl Drop for Stream {
    fn drop(&mut self) {
        unsafe {
            (self.lib.stream_stop)(self.stream);
            (self.lib.g_object_unref)(self.stream);
        }
    }
}

/// The camera's video.
struct Camera(&'static Lib);

impl Camera {
    /// The picture sizes of a channel for a format, largest first. Empty when the device does not tell.
    unsafe fn resolutions(&self, channel: Object, format: u32) -> Vec<(u32, u32)> {
        let lib = self.0;
        let filter = Map::new(lib);
        filter.uint("format", format);
        let mut error = std::ptr::null_mut();
        let set = (lib.channel_get_resolutions)(channel, filter.0 .1, &mut error);
        if set.is_null() {
            if !error.is_null() {
                glib::take_error(error);
            }
            return Vec::new();
        }
        // VdoResolutionSet: a gsize count, then that many pairs of guint32 (width, height).
        let count = (*(set as *const usize)).min(MAX_RESOLUTIONS);
        let pairs = (set as *const u8).add(std::mem::size_of::<usize>()) as *const [u32; 2];
        let mut list: Vec<(u32, u32)> = (0..count).map(|i| pairs.add(i).read_unaligned()).map(|[w, h]| (w, h)).filter(|&(w, h)| w > 0 && h > 0).collect();
        if let Ok(g) = glib::glib() {
            (g.g_free)(set);
        }
        list.sort_by(|a, b| (b.0 as u64 * b.1 as u64).cmp(&(a.0 as u64 * a.1 as u64)).then(b.0.cmp(&a.0)));
        list.dedup();
        list
    }
}

impl Video for Camera {
    fn channels(&self) -> Result<Vec<Channel>, VdoError> {
        let lib = self.0;
        unsafe {
            let mut error = std::ptr::null_mut();
            let list = (lib.channel_get_all)(&mut error);
            if list.is_null() && !error.is_null() {
                return Err(failure(error));
            }
            let mut channels = Vec::new();
            let mut node = list;
            while !node.is_null() {
                // Every channel of the list is ours to release.
                let channel = Owned(lib, (*node).data);
                node = (*node).next;
                if channel.1.is_null() {
                    continue;
                }
                // Seen on a P3265-V, AXIS OS 12.11: the info map has "rotation" (uint32) and "type"
                // ("input" for the sensor, "view" for a view area); the settings map of a view
                // area has "enabled" (boolean), "name" (string) and "framerate" (double), that of
                // the sensor has none of them. A view area that is switched off gives no stream.
                let id = (lib.channel_get_id)(channel.1);
                let info = Owned(lib, (lib.channel_get_info)(channel.1, std::ptr::null_mut()));
                let settings = Owned(lib, (lib.channel_get_settings)(channel.1, std::ptr::null_mut()));
                let (mut name, mut framerate, mut rotation) = (String::new(), 0.0, 0);
                if !settings.1.is_null() {
                    if (lib.map_get_boolean)(settings.1, Map::key("enabled").as_ptr(), 1) == 0 {
                        continue;
                    }
                    let text = (lib.map_get_string)(settings.1, Map::key("name").as_ptr(), std::ptr::null_mut(), std::ptr::null());
                    if !text.is_null() {
                        // Copied: the text is the map's.
                        name = CStr::from_ptr(text).to_string_lossy().into_owned();
                    }
                    framerate = (lib.map_get_double)(settings.1, Map::key("framerate").as_ptr(), 0.0);
                }
                if !info.1.is_null() {
                    rotation = (lib.map_get_uint32)(info.1, Map::key("rotation").as_ptr(), 0);
                }
                channels.push(Channel { id, name, framerate, rotation, resolutions: self.resolutions(channel.1, VDO_FORMAT_JPEG) });
            }
            if !list.is_null() {
                (lib.g_list_free)(list);
            }
            channels.sort_by_key(|c| c.id);
            Ok(channels)
        }
    }

    fn jpeg(&self, channel: u32, width: u32, height: u32, cancelled: &dyn Fn() -> bool) -> Result<Jpeg, VdoError> {
        let settings = Map::new(self.0);
        settings.uint("format", VDO_FORMAT_JPEG);
        settings.uint("channel", channel);
        if width > 0 && height > 0 {
            settings.uint("width", width);
            settings.uint("height", height);
        }
        let stream = Stream::start(self.0, &settings)?;
        let buffer = stream.next(cancelled)?;
        let (facts, data, size) = stream.read(&buffer)?;
        if size > files::MAX_FILE {
            return fail(E_LIMIT, "The picture is larger than 4 MB, ask for a smaller size");
        }
        // Copied while the buffer is held; buffer and stream are released when this returns.
        let bytes = unsafe { std::slice::from_raw_parts(data, size) }.to_vec();
        Ok(Jpeg { bytes, facts })
    }

    fn look(&self, channel: u32) -> Result<Box<dyn Source>, VdoError> {
        let lib = self.0;
        // The smallest size the channel offers that has the shape of the whole picture (another
        // shape would cut the sides off) and is still wide enough to tell things apart.
        let (width, height) = unsafe {
            let mut error = std::ptr::null_mut();
            let object = Owned(lib, (lib.channel_get)(channel, &mut error));
            if object.1.is_null() {
                return Err(failure(error));
            }
            let sizes = self.resolutions(object.1, VDO_FORMAT_JPEG);
            // The library also gives an object for a number that no channel has; such a
            // channel offers no sizes.
            let Some(&(full_width, full_height)) = sizes.first() else {
                return fail(E_ARGUMENT, format!("There is no channel {channel}"));
            };
            let same_shape = |s: &&(u32, u32)| s.0 as u64 * full_height as u64 == s.1 as u64 * full_width as u64;
            sizes.iter().rev().filter(same_shape).find(|s| s.0 >= LOOK_WIDTH).copied().unwrap_or((full_width, full_height))
        };
        // Only the brightness plane is needed: "Y800" is that alone, "NV12" has it first.
        let mut last = None;
        for subformat in ["Y800", "NV12"] {
            let settings = Map::new(lib);
            settings.uint("format", VDO_FORMAT_YUV);
            settings.text("subformat", subformat);
            settings.uint("channel", channel);
            settings.uint("width", width);
            settings.uint("height", height);
            settings.double("framerate", LOOK_RATE);
            settings.uint("buffer.strategy", VDO_BUFFER_STRATEGY_INFINITE);
            match Stream::start(lib, &settings) {
                Ok(stream) => {
                    // What the stream really is: the camera may have chosen another size.
                    let info = stream.info()?;
                    let number = |name: &str, default: u32| unsafe { (lib.map_get_uint32)(info.1, Map::key(name).as_ptr(), default) };
                    let (width, height) = (number("width", width), number("height", height));
                    let pitch = number("pitch", width).max(width);
                    return Ok(Box::new(Grey { stream, width: width as usize, height: height as usize, pitch: pitch as usize }));
                }
                Err(e) => last = Some(e),
            }
        }
        Err(last.expect("two attempts"))
    }
}

/// The small grey stream of the camera.
struct Grey {
    stream: Stream,
    width: usize,
    height: usize,
    /// Bytes from one row of the picture to the next.
    pitch: usize,
}

impl Source for Grey {
    fn luma(&mut self, cancelled: &dyn Fn() -> bool) -> Result<Luma, VdoError> {
        let mut buffer = self.stream.newest(cancelled)?;
        let (mut facts, mut data, mut size) = self.stream.read(&buffer)?;
        // The camera sends only a few pictures ahead. When the script did something else for a
        // while, those that waited are old: take the next one, which is new.
        for _ in 0..3 {
            if now_ms() - facts.time <= STALE_MS {
                break;
            }
            drop(buffer);
            buffer = self.stream.newest(cancelled)?;
            (facts, data, size) = self.stream.read(&buffer)?;
        }
        let (width, height, pitch) = (self.width, self.height, self.pitch);
        // The brightness plane must lie inside the data before any of it is read.
        if width == 0 || height == 0 || size < pitch * (height - 1) + width {
            return fail(E_PICTURE, "The camera sent a picture of an unexpected size");
        }
        let plane = unsafe { std::slice::from_raw_parts(data, size) };
        // A large picture is sampled, so the work per call stays small.
        let mut step = 1;
        while (width / step) * (height / step) > LOOK_PIXELS {
            step += 1;
        }
        let (columns, rows) = (width / step, height / step);
        let mut pixels = Vec::with_capacity(columns * rows);
        for y in 0..rows {
            let row = &plane[y * step * pitch..y * step * pitch + width];
            pixels.extend(row.iter().step_by(step).take(columns));
        }
        Ok(Luma { width: width as u32, height: height as u32, columns, rows, pixels, facts })
    }
}

// ---- The stand-in for work on a PC (`--dev`) ----

/// One channel with one picture size. A snapshot is a small drawn picture, whatever size is
/// asked for; the grey stream is a pattern whose brightness goes up and down over half a minute.
struct Fake;

const FAKE_JPEG: &[u8] = include_bytes!("vdo-dev.jpg");

impl Video for Fake {
    fn channels(&self) -> Result<Vec<Channel>, VdoError> {
        Ok(vec![Channel { id: 1, name: "View Area 1".into(), framerate: 30.0, rotation: 0, resolutions: vec![(160, 90)] }])
    }

    fn jpeg(&self, channel: u32, _width: u32, _height: u32, _cancelled: &dyn Fn() -> bool) -> Result<Jpeg, VdoError> {
        if channel != 1 {
            return fail(1, format!("There is no channel {channel}"));
        }
        Ok(Jpeg { bytes: FAKE_JPEG.to_vec(), facts: Facts { size: FAKE_JPEG.len() as u32, kind: VDO_FRAME_TYPE_JPEG, sequence: 0, time: now_ms() } })
    }

    fn look(&self, channel: u32) -> Result<Box<dyn Source>, VdoError> {
        if channel != 1 {
            return fail(1, format!("There is no channel {channel}"));
        }
        Ok(Box::new(FakeSource(0)))
    }
}

struct FakeSource(u32);

impl Source for FakeSource {
    fn luma(&mut self, cancelled: &dyn Fn() -> bool) -> Result<Luma, VdoError> {
        // Pictures come five times per second.
        for _ in 0..4 {
            if cancelled() {
                return fail(E_RUN_ENDED, "The run ended while waiting for a picture");
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        let (columns, rows) = (160usize, 90usize);
        let wave = ((now_ms() / 30_000.0 * std::f64::consts::TAU).sin() + 1.0) / 2.0;
        let level = 40.0 + 150.0 * wave;
        let pixels = (0..columns * rows).map(|i| (level * (0.5 + (i % columns) as f64 / columns as f64)).min(255.0) as u8).collect();
        let sequence = self.0;
        self.0 += 1;
        Ok(Luma { width: columns as u32, height: rows as u32, columns, rows, pixels, facts: Facts { size: (columns * rows) as u32, kind: VDO_FRAME_TYPE_YUV, sequence, time: now_ms() } })
    }
}

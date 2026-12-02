//! The overlay package, native side: text, boxes and lines in the video through the axoverlay2
//! library, drawn with cairo. Signatures are from axoverlay2.h and cairo/cairo.h, ACAP Native SDK
//! 12.5.0. Both libraries are opened at start (dlopen), never linked.
//!
//! How axoverlay2 works: there are no callbacks and no main loop. The client creates an overlay
//! (properties + which streams it is matched to), asks for a buffer, draws into it and submits it.
//! The device keeps showing the submitted buffer on every matching stream, also on streams that
//! start later, until the overlay is removed or the client's connection ends. One pixel of the
//! buffer is one pixel of each stream, so a stream of lower resolution shows the overlay larger in
//! relation to the picture (seen on a P3265-V, AXIS OS 12).
//!
//! A script builds the content of an overlay as a list of shapes (kept here, per run) and `show`
//! draws that list into a buffer. Every overlay belongs to the run that created it and is removed
//! when the run ends, however it ends (`Owned` is a field of the run's `State` and removes them
//! in `Drop`).

use crate::bindings::host::overlay::overlays as wit;
use crate::glib;
use crate::run::State;
use std::collections::BTreeMap;
use std::ffi::{c_char, c_int, c_uint, c_void, CStr, CString};
use std::sync::atomic::{AtomicI32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// Overlays one run may have at the same time.
const MAX_OVERLAYS: usize = 8;
/// Shapes in the content of one overlay.
const MAX_SHAPES: usize = 500;
/// Bytes of one text.
const MAX_TEXT: usize = 500;
/// Largest overlay: the pixels of a 1920 x 1080 picture (8 MB per buffer).
const MAX_PIXELS: u64 = 1920 * 1080;
/// How long `show` waits for a free buffer.
const BUFFER_WAIT: Duration = Duration::from_secs(2);
const STEP: Duration = Duration::from_millis(50);

// Error codes of this package; 0 to 4 are the library's (axo_err_code).
const E_UNKNOWN: u32 = 101;
const E_ARGUMENT: u32 = 102;
const E_LIMIT: u32 = 103;
const E_DRAW: u32 = 104;

pub struct OverlayError {
    pub code: u32,
    pub message: String,
}

fn error(code: u32, message: impl Into<String>) -> OverlayError {
    OverlayError { code, message: message.into() }
}

/// One shape of an overlay's content. Coordinates are pixels from the overlay's top left corner;
/// a colour is red, green, blue, alpha from 0 to 1.
pub enum Shape {
    Text { x: f64, y: f64, text: CString, size: f64, color: [f64; 4] },
    /// `line` is the width of the outline; 0 fills the rectangle.
    Rect { x: f64, y: f64, width: f64, height: f64, color: [f64; 4], line: f64 },
    Line { x1: f64, y1: f64, x2: f64, y2: f64, color: [f64; 4], width: f64 },
}

pub trait Overlays: Send + Sync {
    /// Creates an overlay whose top left corner is at (x, y), fractions of the picture from 0 to 1.
    /// Returns the library's id.
    fn create(&self, x: f64, y: f64, width: u32, height: u32) -> Result<i32, OverlayError>;
    /// Draws the shapes into a fresh, transparent buffer and shows it.
    fn draw(&self, id: i32, shapes: &[Shape], cancelled: &dyn Fn() -> bool) -> Result<(), OverlayError>;
    fn place(&self, id: i32, x: f64, y: f64) -> Result<(), OverlayError>;
    fn remove(&self, id: i32) -> Result<(), OverlayError>;
}

/// What a run holds of this package.
pub type Handle = Arc<dyn Overlays>;

/// Opens the package: the camera's libraries, or a stand-in that draws nothing for work on a PC.
pub fn open(dev: bool) -> Result<Handle, String> {
    if dev {
        return Ok(Arc::new(Fake(AtomicI32::new(1))));
    }
    Ok(Arc::new(Native::open()?))
}

// ---- The overlays of one run ----

/// The overlays a run has created. A field of the run's `State`: when the run ends, however it
/// ends, the state is dropped and every overlay that is left is removed from the video.
#[derive(Default)]
pub struct Owned {
    handle: Option<Handle>,
    next: u32,
    items: BTreeMap<u32, Item>,
}

struct Item {
    native: i32,
    shapes: Vec<Shape>,
}

impl Drop for Owned {
    fn drop(&mut self) {
        let Some(handle) = &self.handle else { return };
        for (id, item) in &self.items {
            if let Err(e) = handle.remove(item.native) {
                eprintln!("overlay {id}: not removed at the end of the run: {}", e.message);
            }
        }
    }
}

// ---- The script-facing functions (the WIT interface), on the state of a run ----

fn wit_error(e: OverlayError) -> wit::Error {
    wit::Error { code: e.code, message: e.message }
}

fn handle(state: &State) -> Result<Handle, wit::Error> {
    state.packages.overlay.clone().ok_or_else(|| wit::Error { code: 100, message: "overlay is not available on this device".into() })
}

fn item(state: &mut State, id: u32) -> Result<&mut Item, wit::Error> {
    state.overlay.items.get_mut(&id).ok_or_else(|| wit_error(error(E_UNKNOWN, format!("There is no overlay {id}"))))
}

fn finite(values: &[f64]) -> Result<(), wit::Error> {
    if values.iter().all(|v| v.is_finite()) {
        return Ok(());
    }
    Err(wit_error(error(E_ARGUMENT, "A number is not finite")))
}

/// "#rgb", "#rrggbb" or "#rrggbbaa" as red, green, blue, alpha from 0 to 1.
fn color(text: &str) -> Result<[f64; 4], wit::Error> {
    let bad = || wit_error(error(E_ARGUMENT, format!("\"{text}\" is not a colour, write \"#rrggbb\" or \"#rrggbbaa\"")));
    let hex = text.strip_prefix('#').ok_or_else(bad)?;
    if !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(bad());
    }
    let digit = |i: usize| u8::from_str_radix(&hex[i..i + 1], 16).unwrap_or(0) as f64;
    let pair = |i: usize| (digit(i) * 16.0 + digit(i + 1)) / 255.0;
    match hex.len() {
        3 => Ok([digit(0) / 15.0, digit(1) / 15.0, digit(2) / 15.0, 1.0]),
        6 => Ok([pair(0), pair(2), pair(4), 1.0]),
        8 => Ok([pair(0), pair(2), pair(4), pair(6)]),
        _ => Err(bad()),
    }
}

fn push(state: &mut State, id: u32, shape: Shape) -> Result<(), wit::Error> {
    let item = item(state, id)?;
    if item.shapes.len() >= MAX_SHAPES {
        return Err(wit_error(error(E_LIMIT, format!("An overlay holds at most {MAX_SHAPES} shapes, call overlay.clear first"))));
    }
    item.shapes.push(shape);
    Ok(())
}

impl wit::Host for State {
    fn add(&mut self, x: f64, y: f64, width: u32, height: u32) -> Result<u32, wit::Error> {
        let handle = handle(self)?;
        finite(&[x, y])?;
        if width == 0 || height == 0 || width as u64 * height as u64 > MAX_PIXELS {
            return Err(wit_error(error(E_ARGUMENT, "The size must be at least 1 x 1 and at most 1920 x 1080 pixels in total")));
        }
        if self.overlay.items.len() >= MAX_OVERLAYS {
            return Err(wit_error(error(E_LIMIT, format!("A script has at most {MAX_OVERLAYS} overlays at a time"))));
        }
        let native = handle.create(x, y, width, height).map_err(wit_error)?;
        let owned = &mut self.overlay;
        owned.handle = Some(handle);
        owned.next += 1;
        owned.items.insert(owned.next, Item { native, shapes: Vec::new() });
        Ok(owned.next)
    }

    fn text(&mut self, id: u32, x: f64, y: f64, text: String, size: f64, color_text: String) -> Result<(), wit::Error> {
        finite(&[x, y, size])?;
        let color = color(&color_text)?;
        if text.len() > MAX_TEXT {
            return Err(wit_error(error(E_ARGUMENT, format!("A text has at most {MAX_TEXT} bytes"))));
        }
        let text = CString::new(text).map_err(|_| wit_error(error(E_ARGUMENT, "The text must not contain a zero character")))?;
        push(self, id, Shape::Text { x, y, text, size, color })
    }

    fn rect(&mut self, id: u32, x: f64, y: f64, width: f64, height: f64, color_text: String, line: f64) -> Result<(), wit::Error> {
        finite(&[x, y, width, height, line])?;
        let color = color(&color_text)?;
        push(self, id, Shape::Rect { x, y, width, height, color, line })
    }

    fn line(&mut self, id: u32, x1: f64, y1: f64, x2: f64, y2: f64, color_text: String, width: f64) -> Result<(), wit::Error> {
        finite(&[x1, y1, x2, y2, width])?;
        let color = color(&color_text)?;
        push(self, id, Shape::Line { x1, y1, x2, y2, color, width })
    }

    fn clear(&mut self, id: u32) -> Result<(), wit::Error> {
        item(self, id)?.shapes.clear();
        Ok(())
    }

    fn show(&mut self, id: u32) -> Result<(), wit::Error> {
        let handle = handle(self)?;
        let state: &State = self;
        let item = state.overlay.items.get(&id).ok_or_else(|| wit_error(error(E_UNKNOWN, format!("There is no overlay {id}"))))?;
        handle.draw(item.native, &item.shapes, &|| state.cancelled()).map_err(wit_error)
    }

    fn move_(&mut self, id: u32, x: f64, y: f64) -> Result<(), wit::Error> {
        let handle = handle(self)?;
        finite(&[x, y])?;
        let native = item(self, id)?.native;
        handle.place(native, x, y).map_err(wit_error)
    }

    fn remove(&mut self, id: u32) -> Result<(), wit::Error> {
        let handle = handle(self)?;
        let native = item(self, id)?.native;
        // The overlay is forgotten also when the library fails: there is nothing more to do with it.
        self.overlay.items.remove(&id);
        handle.remove(native).map_err(wit_error)
    }
}

// ---- The native libraries ----

type Ptr = *mut c_void;
/// axo_err: only the library can create and read it.
type AxoErr = *mut c_void;

const AXO_ERR_WAIT: u32 = 3;
const AXO_FORMAT_ARGB32: c_int = 1;
const CAIRO_FORMAT_ARGB32: c_int = 0;
const CAIRO_OPERATOR_SOURCE: c_int = 1;
const CAIRO_OPERATOR_OVER: c_int = 2;
const CAIRO_FONT_SLANT_NORMAL: c_int = 0;
const CAIRO_FONT_WEIGHT_NORMAL: c_int = 0;

/// cairo_font_extents_t.
#[repr(C)]
#[derive(Default)]
struct FontExtents {
    ascent: f64,
    descent: f64,
    height: f64,
    max_x_advance: f64,
    max_y_advance: f64,
}

/// The functions of libaxoverlay2. The pointers stay valid while the library is held.
struct Axo {
    create_overlay: unsafe extern "C" fn(Ptr, Ptr, *mut AxoErr) -> c_int,
    remove_overlay: unsafe extern "C" fn(c_int, *mut AxoErr) -> bool,
    adjust_overlay: unsafe extern "C" fn(c_int, Ptr, *mut AxoErr) -> bool,
    props_new: unsafe extern "C" fn() -> Ptr,
    props_free: unsafe extern "C" fn(Ptr),
    props_set_format: unsafe extern "C" fn(Ptr, c_int),
    props_set_size: unsafe extern "C" fn(Ptr, c_uint, c_uint),
    props_set_position: unsafe extern "C" fn(Ptr, f64, f64),
    props_set_position_reference: unsafe extern "C" fn(Ptr, *const c_char),
    props_set_anchor_point: unsafe extern "C" fn(Ptr, f64, f64),
    match_new: unsafe extern "C" fn() -> Ptr,
    match_free: unsafe extern "C" fn(Ptr),
    match_camera: unsafe extern "C" fn(Ptr, *const c_char),
    get_buffer: unsafe extern "C" fn(c_int, Ptr, *mut AxoErr) -> Ptr,
    submit_buffer: unsafe extern "C" fn(Ptr, Ptr, *mut AxoErr) -> bool,
    buffer_get_data: unsafe extern "C" fn(Ptr, *mut AxoErr) -> *mut c_char,
    buffer_get_byte_size: unsafe extern "C" fn(Ptr) -> usize,
    buffer_get_width: unsafe extern "C" fn(Ptr) -> c_uint,
    buffer_get_height: unsafe extern "C" fn(Ptr) -> c_uint,
    err_get_message: unsafe extern "C" fn(AxoErr) -> *const c_char,
    err_get_code: unsafe extern "C" fn(AxoErr) -> c_int,
    err_clear: unsafe extern "C" fn(*mut AxoErr),
    _library: libloading::Library,
}

/// The functions of libcairo that the drawing needs.
struct Cairo {
    image_surface_create: unsafe extern "C" fn(c_int, c_int, c_int) -> Ptr,
    image_surface_get_data: unsafe extern "C" fn(Ptr) -> *mut u8,
    image_surface_get_stride: unsafe extern "C" fn(Ptr) -> c_int,
    surface_flush: unsafe extern "C" fn(Ptr),
    surface_status: unsafe extern "C" fn(Ptr) -> c_int,
    surface_destroy: unsafe extern "C" fn(Ptr),
    create: unsafe extern "C" fn(Ptr) -> Ptr,
    destroy: unsafe extern "C" fn(Ptr),
    status: unsafe extern "C" fn(Ptr) -> c_int,
    status_to_string: unsafe extern "C" fn(c_int) -> *const c_char,
    set_operator: unsafe extern "C" fn(Ptr, c_int),
    set_source_rgba: unsafe extern "C" fn(Ptr, f64, f64, f64, f64),
    paint: unsafe extern "C" fn(Ptr),
    set_line_width: unsafe extern "C" fn(Ptr, f64),
    move_to: unsafe extern "C" fn(Ptr, f64, f64),
    line_to: unsafe extern "C" fn(Ptr, f64, f64),
    rectangle: unsafe extern "C" fn(Ptr, f64, f64, f64, f64),
    stroke: unsafe extern "C" fn(Ptr),
    fill: unsafe extern "C" fn(Ptr),
    select_font_face: unsafe extern "C" fn(Ptr, *const c_char, c_int, c_int),
    set_font_size: unsafe extern "C" fn(Ptr, f64),
    font_extents: unsafe extern "C" fn(Ptr, *mut FontExtents),
    show_text: unsafe extern "C" fn(Ptr, *const c_char),
    _library: libloading::Library,
}

struct Libraries {
    axo: Axo,
    cairo: Cairo,
}

/// Calls into the libraries are serialized, one at a time.
struct Native(Mutex<Libraries>);

impl Native {
    /// Opens both libraries and starts axoverlay. The error names what was missing.
    fn open() -> Result<Native, String> {
        unsafe {
            let library = glib::open("libcairo.so.2")?;
            let cairo = Cairo {
                image_surface_create: glib::symbol(&library, "cairo_image_surface_create")?,
                image_surface_get_data: glib::symbol(&library, "cairo_image_surface_get_data")?,
                image_surface_get_stride: glib::symbol(&library, "cairo_image_surface_get_stride")?,
                surface_flush: glib::symbol(&library, "cairo_surface_flush")?,
                surface_status: glib::symbol(&library, "cairo_surface_status")?,
                surface_destroy: glib::symbol(&library, "cairo_surface_destroy")?,
                create: glib::symbol(&library, "cairo_create")?,
                destroy: glib::symbol(&library, "cairo_destroy")?,
                status: glib::symbol(&library, "cairo_status")?,
                status_to_string: glib::symbol(&library, "cairo_status_to_string")?,
                set_operator: glib::symbol(&library, "cairo_set_operator")?,
                set_source_rgba: glib::symbol(&library, "cairo_set_source_rgba")?,
                paint: glib::symbol(&library, "cairo_paint")?,
                set_line_width: glib::symbol(&library, "cairo_set_line_width")?,
                move_to: glib::symbol(&library, "cairo_move_to")?,
                line_to: glib::symbol(&library, "cairo_line_to")?,
                rectangle: glib::symbol(&library, "cairo_rectangle")?,
                stroke: glib::symbol(&library, "cairo_stroke")?,
                fill: glib::symbol(&library, "cairo_fill")?,
                select_font_face: glib::symbol(&library, "cairo_select_font_face")?,
                set_font_size: glib::symbol(&library, "cairo_set_font_size")?,
                font_extents: glib::symbol(&library, "cairo_font_extents")?,
                show_text: glib::symbol(&library, "cairo_show_text")?,
                _library: library,
            };
            let library = glib::open("libaxoverlay2.so.2")?;
            let start: unsafe extern "C" fn(Ptr, *mut AxoErr) -> bool = glib::symbol(&library, "axo_start")?;
            let axo = Axo {
                create_overlay: glib::symbol(&library, "axo_create_overlay")?,
                remove_overlay: glib::symbol(&library, "axo_remove_overlay")?,
                adjust_overlay: glib::symbol(&library, "axo_adjust_overlay")?,
                props_new: glib::symbol(&library, "axo_props_new")?,
                props_free: glib::symbol(&library, "axo_props_free")?,
                props_set_format: glib::symbol(&library, "axo_props_set_format")?,
                props_set_size: glib::symbol(&library, "axo_props_set_size")?,
                props_set_position: glib::symbol(&library, "axo_props_set_position")?,
                props_set_position_reference: glib::symbol(&library, "axo_props_set_position_reference")?,
                props_set_anchor_point: glib::symbol(&library, "axo_props_set_anchor_point")?,
                match_new: glib::symbol(&library, "axo_match_new")?,
                match_free: glib::symbol(&library, "axo_match_free")?,
                match_camera: glib::symbol(&library, "axo_match_camera")?,
                get_buffer: glib::symbol(&library, "axo_get_buffer")?,
                submit_buffer: glib::symbol(&library, "axo_submit_buffer")?,
                buffer_get_data: glib::symbol(&library, "axo_buffer_get_data")?,
                buffer_get_byte_size: glib::symbol(&library, "axo_buffer_get_byte_size")?,
                buffer_get_width: glib::symbol(&library, "axo_buffer_get_width")?,
                buffer_get_height: glib::symbol(&library, "axo_buffer_get_height")?,
                err_get_message: glib::symbol(&library, "axo_err_get_message")?,
                err_get_code: glib::symbol(&library, "axo_err_get_code")?,
                err_clear: glib::symbol(&library, "axo_err_clear")?,
                _library: library,
            };
            // The library stays started for the host's lifetime; the device removes what is left
            // of a client when its process ends.
            let mut err: AxoErr = std::ptr::null_mut();
            if !start(std::ptr::null_mut(), &mut err) {
                return Err(format!("axo_start: {}", axo.take(err).message));
            }
            Ok(Native(Mutex::new(Libraries { axo, cairo })))
        }
    }
}

// The libraries hold no thread-bound state that we know of, and every call goes through the mutex.
unsafe impl Send for Libraries {}

impl Axo {
    /// Copies an axo_err into Rust and frees it.
    ///
    /// # Safety
    /// `err` must be null or an error this library returned.
    unsafe fn take(&self, mut err: AxoErr) -> OverlayError {
        if err.is_null() {
            return error(0, "The library gave no reason");
        }
        let code = (self.err_get_code)(err) as u32;
        let text = (self.err_get_message)(err);
        let message = if text.is_null() { String::new() } else { CStr::from_ptr(text).to_string_lossy().into_owned() };
        (self.err_clear)(&mut err);
        error(code, message)
    }

    /// Sets the position of the overlay's top left corner; (x, y) are fractions of the picture.
    /// A new overlay also gets the coordinate system, which the library refuses to set again later
    /// ("reference can be set only when overlay is created").
    unsafe fn position(&self, props: Ptr, x: f64, y: f64, new: bool) {
        if new {
            // "channel": -1 is the left or top edge of the picture, +1 the right or bottom edge.
            // The anchor point (0, 0) is the overlay's own top left corner.
            (self.props_set_position_reference)(props, c"channel".as_ptr());
            (self.props_set_anchor_point)(props, 0.0, 0.0);
        }
        (self.props_set_position)(props, x * 2.0 - 1.0, y * 2.0 - 1.0);
    }
}

impl Cairo {
    /// Draws the shapes into a new transparent ARGB32 surface of the given size and hands its
    /// pixels to `copy` (data, stride).
    unsafe fn render(&self, width: u32, height: u32, shapes: &[Shape], copy: impl FnOnce(*const u8, usize)) -> Result<(), OverlayError> {
        let surface = (self.image_surface_create)(CAIRO_FORMAT_ARGB32, width as c_int, height as c_int);
        let cr = (self.create)(surface);
        (self.set_operator)(cr, CAIRO_OPERATOR_SOURCE);
        (self.set_source_rgba)(cr, 0.0, 0.0, 0.0, 0.0);
        (self.paint)(cr);
        (self.set_operator)(cr, CAIRO_OPERATOR_OVER);
        (self.select_font_face)(cr, c"sans-serif".as_ptr(), CAIRO_FONT_SLANT_NORMAL, CAIRO_FONT_WEIGHT_NORMAL);
        for shape in shapes {
            match shape {
                Shape::Text { x, y, text, size, color } => {
                    (self.set_source_rgba)(cr, color[0], color[1], color[2], color[3]);
                    (self.set_font_size)(cr, *size);
                    // (x, y) is the top left corner of the text; cairo wants the baseline.
                    let mut extents = FontExtents::default();
                    (self.font_extents)(cr, &mut extents);
                    (self.move_to)(cr, *x, *y + extents.ascent);
                    (self.show_text)(cr, text.as_ptr());
                }
                Shape::Rect { x, y, width, height, color, line } => {
                    (self.set_source_rgba)(cr, color[0], color[1], color[2], color[3]);
                    if *line > 0.0 {
                        // The outline lies inside the rectangle.
                        (self.set_line_width)(cr, *line);
                        (self.rectangle)(cr, *x + *line / 2.0, *y + *line / 2.0, *width - *line, *height - *line);
                        (self.stroke)(cr);
                    } else {
                        (self.rectangle)(cr, *x, *y, *width, *height);
                        (self.fill)(cr);
                    }
                }
                Shape::Line { x1, y1, x2, y2, color, width } => {
                    (self.set_source_rgba)(cr, color[0], color[1], color[2], color[3]);
                    (self.set_line_width)(cr, *width);
                    (self.move_to)(cr, *x1, *y1);
                    (self.line_to)(cr, *x2, *y2);
                    (self.stroke)(cr);
                }
            }
        }
        let mut status = (self.status)(cr);
        (self.destroy)(cr);
        if status == 0 {
            status = (self.surface_status)(surface);
        }
        let result = if status == 0 {
            (self.surface_flush)(surface);
            copy((self.image_surface_get_data)(surface), (self.image_surface_get_stride)(surface) as usize);
            Ok(())
        } else {
            // The text belongs to cairo and is never freed.
            let text = (self.status_to_string)(status);
            Err(error(E_DRAW, format!("cairo: {}", if text.is_null() { "".into() } else { CStr::from_ptr(text).to_string_lossy() })))
        };
        (self.surface_destroy)(surface);
        result
    }
}

impl Overlays for Native {
    fn create(&self, x: f64, y: f64, width: u32, height: u32) -> Result<i32, OverlayError> {
        let lib = self.0.lock().unwrap();
        let axo = &lib.axo;
        unsafe {
            let props = (axo.props_new)();
            (axo.props_set_format)(props, AXO_FORMAT_ARGB32);
            (axo.props_set_size)(props, width, height);
            axo.position(props, x, y, true);
            // Every stream of the first video channel shows the overlay, also streams that start later.
            let matching = (axo.match_new)();
            (axo.match_camera)(matching, c"1".as_ptr());
            let mut err: AxoErr = std::ptr::null_mut();
            let id = (axo.create_overlay)(props, matching, &mut err);
            (axo.props_free)(props);
            (axo.match_free)(matching);
            if id < 0 {
                return Err(axo.take(err));
            }
            Ok(id)
        }
    }

    fn draw(&self, id: i32, shapes: &[Shape], cancelled: &dyn Fn() -> bool) -> Result<(), OverlayError> {
        let started = Instant::now();
        loop {
            {
                let lib = self.0.lock().unwrap();
                let axo = &lib.axo;
                unsafe {
                    let mut err: AxoErr = std::ptr::null_mut();
                    let buffer = (axo.get_buffer)(id, std::ptr::null_mut(), &mut err);
                    if !buffer.is_null() {
                        return draw_into(&lib, buffer, shapes);
                    }
                    let e = axo.take(err);
                    // Every buffer is in use for the moment: try again shortly.
                    if e.code != AXO_ERR_WAIT || started.elapsed() >= BUFFER_WAIT || cancelled() {
                        return Err(e);
                    }
                }
            }
            std::thread::sleep(STEP);
        }
    }

    fn place(&self, id: i32, x: f64, y: f64) -> Result<(), OverlayError> {
        let lib = self.0.lock().unwrap();
        let axo = &lib.axo;
        unsafe {
            let props = (axo.props_new)();
            axo.position(props, x, y, false);
            let mut err: AxoErr = std::ptr::null_mut();
            let ok = (axo.adjust_overlay)(id, props, &mut err);
            (axo.props_free)(props);
            if !ok {
                return Err(axo.take(err));
            }
            Ok(())
        }
    }

    fn remove(&self, id: i32) -> Result<(), OverlayError> {
        let lib = self.0.lock().unwrap();
        unsafe {
            let mut err: AxoErr = std::ptr::null_mut();
            if !(lib.axo.remove_overlay)(id, &mut err) {
                return Err(lib.axo.take(err));
            }
            Ok(())
        }
    }
}

/// Draws into a buffer of the library and submits it. A buffer that was handed out is always
/// submitted, there is no other way to give it back.
///
/// # Safety
/// `buffer` must come from axo_get_buffer and not be submitted yet.
unsafe fn draw_into(lib: &Libraries, buffer: Ptr, shapes: &[Shape]) -> Result<(), OverlayError> {
    let axo = &lib.axo;
    // The buffer can be larger than the overlay that was asked for (alignment of the hardware).
    let (width, height) = ((axo.buffer_get_width)(buffer), (axo.buffer_get_height)(buffer));
    let size = (axo.buffer_get_byte_size)(buffer);
    let mut err: AxoErr = std::ptr::null_mut();
    let data = (axo.buffer_get_data)(buffer, &mut err) as *mut u8;
    let row = width as usize * 4;
    let drawn = if data.is_null() {
        Err(axo.take(err))
    } else if width == 0 || height == 0 || row * height as usize > size {
        Err(error(E_DRAW, format!("The buffer of {size} bytes does not fit {width} x {height} pixels")))
    } else {
        // Overlay buffers are device memory: draw in ordinary memory first, then copy the rows.
        std::ptr::write_bytes(data, 0, size);
        lib.cairo.render(width, height, shapes, |pixels, stride| {
            for y in 0..height as usize {
                std::ptr::copy_nonoverlapping(pixels.add(y * stride), data.add(y * row), row.min(stride));
            }
        })
    };
    let mut err: AxoErr = std::ptr::null_mut();
    if !(axo.submit_buffer)(buffer, std::ptr::null_mut(), &mut err) {
        let e = axo.take(err);
        return drawn.and(Err(e));
    }
    drawn
}

// ---- For work on a PC: accepts everything, draws nothing ----

struct Fake(AtomicI32);

impl Overlays for Fake {
    fn create(&self, _x: f64, _y: f64, _width: u32, _height: u32) -> Result<i32, OverlayError> {
        Ok(self.0.fetch_add(1, Ordering::Relaxed))
    }
    fn draw(&self, _id: i32, _shapes: &[Shape], _cancelled: &dyn Fn() -> bool) -> Result<(), OverlayError> {
        Ok(())
    }
    fn place(&self, _id: i32, _x: f64, _y: f64) -> Result<(), OverlayError> {
        Ok(())
    }
    fn remove(&self, _id: i32) -> Result<(), OverlayError> {
        Ok(())
    }
}

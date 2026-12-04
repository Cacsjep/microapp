//! The vapix package, native side: the camera's own VAPIX HTTP API, called from inside the device.
//!
//! The way is the one of the ACAP Native SDK example "vapix": ask the camera over D-Bus for the
//! credentials of a VAPIX service account (com.axis.HTTPConf1.VAPIXServiceAccounts1.GetCredentials,
//! listed in the manifest), then call http://127.0.0.12/... with them (Basic). The credentials are
//! honoured only on 127.0.0.12, and only for the id "default" (param.cgi answers 401 to others).
//!
//! Nothing is linked. D-Bus goes through libgio-2.0.so.0, opened at start (dlopen); signatures are
//! from gio/gdbusconnection.h and glib/gvariant.h. HTTP is a small client of our own on a TCP
//! socket: one request per connection, plain text bodies.
//!
//! The credentials stay in this module: they never reach a script, an error message or the log.

use crate::bindings::host::vapix::http as wit;
use crate::glib::{self, GError};
use crate::run::State;
use std::ffi::{c_char, c_int, c_void, CStr};
use std::io::{ErrorKind, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// The loopback address on which the camera offers VAPIX to ACAPs.
const ADDRESS: Ipv4Addr = Ipv4Addr::new(127, 0, 0, 12);
const PORT: u16 = 80;
/// The largest response body a script can get. A run has 32 MB of memory.
const MAX_BODY: usize = 4 * 1024 * 1024;
const MAX_HEAD: usize = 64 * 1024;
/// A wait is cut into steps of this length, so Stop is noticed.
const STEP: Duration = Duration::from_millis(100);
/// Longest wait for the TCP connection and for the D-Bus answer.
const SETUP_TIMEOUT: Duration = Duration::from_secs(3);

const BAD_ARGUMENT: u32 = 1;
const NO_ACCOUNT: u32 = 2;
const CONNECTION: u32 = 3;
const RUN_ENDED: u32 = 4;
const TOO_LARGE: u32 = 5;
const BAD_ANSWER: u32 = 6;

pub struct VapixError {
    pub code: u32,
    pub message: String,
}

fn error(code: u32, message: impl Into<String>) -> VapixError {
    VapixError { code, message: message.into() }
}

pub struct Request<'a> {
    pub method: &'static str,
    pub path: &'a str,
    /// Content type and body of a POST.
    pub body: Option<(&'a str, &'a [u8])>,
}

pub struct Response {
    pub status: u32,
    pub content_type: String,
    pub body: Vec<u8>,
}

pub trait Vapix: Send + Sync {
    /// Sends one request. `run` tells when the run is over and how much time it has left.
    fn request(&self, request: &Request, run: &State) -> Result<Response, VapixError>;
}

/// What a run holds of this package.
pub type Handle = Arc<dyn Vapix>;

/// Opens the package: D-Bus on the camera, or canned answers for work on a PC.
pub fn open(dev: bool) -> Result<Handle, String> {
    if dev {
        return Ok(Arc::new(Fake));
    }
    Ok(Arc::new(Native::open()?))
}

// ---- The script-facing functions (the WIT interface), on the state of a run ----

fn handle(state: &State) -> Result<&dyn Vapix, wit::Error> {
    state.packages.vapix.as_deref().ok_or_else(|| wit::Error { code: 0, message: "vapix is not available on this device".into() })
}

/// Sends a request and gives the answer as it came, the body as bytes.
fn exchange_for(state: &State, request: Request) -> Result<Response, wit::Error> {
    handle(state)?.request(&request, state).map_err(|e| wit::Error { code: e.code, message: e.message })
}

fn send(state: &State, request: Request) -> Result<wit::Response, wit::Error> {
    let answer = exchange_for(state, request)?;
    // Text only: bytes that are not UTF-8 become the replacement character.
    let body = String::from_utf8(answer.body).unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned());
    Ok(wit::Response { status: answer.status, content_type: answer.content_type, body })
}

/// The path is the only part of the request line a script chooses. It must not be able to end
/// the line (and so add headers or a second request), hence no spaces or control characters.
fn check_path(path: &str) -> Result<(), wit::Error> {
    let bad = |message: &str| Err(wit::Error { code: BAD_ARGUMENT, message: message.into() });
    if !path.starts_with('/') {
        return bad("The path must start with \"/\", for example \"/axis-cgi/param.cgi?action=list\"");
    }
    if path.bytes().any(|b| b <= 0x20 || b >= 0x7f) {
        return bad("The path must not contain spaces, control characters or characters outside ASCII: percent-encode them");
    }
    Ok(())
}

fn check_post(path: &str, content_type: &str) -> Result<(), wit::Error> {
    check_path(path)?;
    if content_type.bytes().any(|b| b < 0x20 || b >= 0x7f) {
        return Err(wit::Error { code: BAD_ARGUMENT, message: "The content type must not contain control characters or characters outside ASCII".into() });
    }
    Ok(())
}

impl wit::Host for State {
    fn get(&mut self, path: String) -> Result<wit::Response, wit::Error> {
        check_path(&path)?;
        send(self, Request { method: "GET", path: &path, body: None })
    }
    fn post(&mut self, path: String, body: String, content_type: String) -> Result<wit::Response, wit::Error> {
        check_post(&path, &content_type)?;
        send(self, Request { method: "POST", path: &path, body: Some((&content_type, body.as_bytes())) })
    }
    fn post_bytes(&mut self, path: String, body: Vec<u8>, content_type: String) -> Result<wit::Response, wit::Error> {
        check_post(&path, &content_type)?;
        if body.len() > MAX_BODY {
            return Err(wit::Error { code: BAD_ARGUMENT, message: format!("The body is larger than {} MB", MAX_BODY / (1024 * 1024)) });
        }
        send(self, Request { method: "POST", path: &path, body: Some((&content_type, &body)) })
    }
    fn get_bytes(&mut self, path: String) -> Result<wit::BytesResponse, wit::Error> {
        check_path(&path)?;
        // The body is handed on as it is, without a copy. It is at most MAX_BODY (4 MB).
        let answer = exchange_for(self, Request { method: "GET", path: &path, body: None })?;
        Ok(wit::BytesResponse { status: answer.status, content_type: answer.content_type, bytes: answer.body })
    }
}

// ---- The service account, over D-Bus (GIO) ----

const BUS_NAME: &CStr = c"com.axis.HTTPConf1";
const OBJECT_PATH: &CStr = c"/com/axis/HTTPConf1/VAPIXServiceAccounts1";
const INTERFACE: &CStr = c"com.axis.HTTPConf1.VAPIXServiceAccounts1";
const METHOD: &CStr = c"GetCredentials";
const METHOD_NAME: &str = "com.axis.HTTPConf1.VAPIXServiceAccounts1.GetCredentials";
const ACCOUNT_ID: &CStr = c"default";
/// GBusType: G_BUS_TYPE_SYSTEM.
const SYSTEM_BUS: c_int = 1;

type Variant = *mut c_void;
type Connection = *mut c_void;

/// The opened library and the functions looked up in it. The pointers stay valid while the
/// library is held. The GVariant and GObject functions come from the libraries GIO itself needs.
struct Gio {
    bus_get_sync: unsafe extern "C" fn(c_int, *mut c_void, *mut *mut GError) -> Connection,
    #[allow(clippy::type_complexity)]
    call_sync: unsafe extern "C" fn(
        Connection,
        *const c_char, // bus name
        *const c_char, // object path
        *const c_char, // interface
        *const c_char, // method
        Variant,       // parameters, consumed
        *const c_void, // reply type, null: any
        c_int,         // flags
        c_int,         // timeout in ms
        *mut c_void,   // cancellable
        *mut *mut GError,
    ) -> Variant,
    object_unref: unsafe extern "C" fn(*mut c_void),
    variant_new_string: unsafe extern "C" fn(*const c_char) -> Variant,
    variant_new_tuple: unsafe extern "C" fn(*const Variant, usize) -> Variant,
    variant_get_type_string: unsafe extern "C" fn(Variant) -> *const c_char,
    variant_get_child_value: unsafe extern "C" fn(Variant, usize) -> Variant,
    variant_get_string: unsafe extern "C" fn(Variant, *mut usize) -> *const c_char,
    variant_unref: unsafe extern "C" fn(Variant),
    _library: libloading::Library,
}

impl Gio {
    fn open() -> Result<Gio, String> {
        glib::glib()?;
        unsafe {
            let library = glib::open("libgio-2.0.so.0")?;
            Ok(Gio {
                bus_get_sync: glib::symbol(&library, "g_bus_get_sync")?,
                call_sync: glib::symbol(&library, "g_dbus_connection_call_sync")?,
                object_unref: glib::symbol(&library, "g_object_unref")?,
                variant_new_string: glib::symbol(&library, "g_variant_new_string")?,
                variant_new_tuple: glib::symbol(&library, "g_variant_new_tuple")?,
                variant_get_type_string: glib::symbol(&library, "g_variant_get_type_string")?,
                variant_get_child_value: glib::symbol(&library, "g_variant_get_child_value")?,
                variant_get_string: glib::symbol(&library, "g_variant_get_string")?,
                variant_unref: glib::symbol(&library, "g_variant_unref")?,
                _library: library,
            })
        }
    }

    /// Asks the camera for the service account and returns the value of the Authorization
    /// header. The error text names the D-Bus method and never holds a part of the answer.
    fn authorization(&self, timeout: Duration) -> Result<String, String> {
        let timeout = timeout.as_millis().clamp(1, SETUP_TIMEOUT.as_millis()) as c_int;
        let answer = unsafe {
            let mut error: *mut GError = std::ptr::null_mut();
            let bus = (self.bus_get_sync)(SYSTEM_BUS, std::ptr::null_mut(), &mut error);
            if bus.is_null() {
                return Err(format!("D-Bus system bus: {}", glib::take_error(error).1));
            }
            // The parameters "(s)": a tuple with the account id. The call takes them over.
            let id = (self.variant_new_string)(ACCOUNT_ID.as_ptr());
            let parameters = (self.variant_new_tuple)(&id, 1);
            let reply = (self.call_sync)(
                bus,
                BUS_NAME.as_ptr(),
                OBJECT_PATH.as_ptr(),
                INTERFACE.as_ptr(),
                METHOD.as_ptr(),
                parameters,
                std::ptr::null(),
                0,
                timeout,
                std::ptr::null_mut(),
                &mut error,
            );
            (self.object_unref)(bus);
            if reply.is_null() {
                return Err(format!("{METHOD_NAME}: {}", glib::take_error(error).1));
            }
            // The answer is copied into Rust and released before anything else happens.
            let mut text = None;
            if CStr::from_ptr((self.variant_get_type_string)(reply)).to_bytes() == b"(s)" {
                let child = (self.variant_get_child_value)(reply, 0);
                text = Some(CStr::from_ptr((self.variant_get_string)(child, std::ptr::null_mut())).to_string_lossy().into_owned());
                (self.variant_unref)(child);
            }
            (self.variant_unref)(reply);
            text
        };
        // "user:pass"
        match answer.as_deref().map(str::trim).and_then(|a| a.split_once(':')) {
            Some((user, pass)) if !user.is_empty() && !pass.is_empty() => Ok(format!("Basic {}", base64(format!("{user}:{pass}").as_bytes()))),
            _ => Err(format!("{METHOD_NAME}: unexpected answer")),
        }
    }
}

fn base64(data: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let n = (chunk[0] as u32) << 16 | (*chunk.get(1).unwrap_or(&0) as u32) << 8 | *chunk.get(2).unwrap_or(&0) as u32;
        out.push(ALPHABET[(n >> 18) as usize & 63] as char);
        out.push(ALPHABET[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { ALPHABET[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { ALPHABET[n as usize & 63] as char } else { '=' });
    }
    out
}

struct Native {
    gio: Gio,
    /// The cached value of the Authorization header.
    authorization: Mutex<Option<String>>,
}

impl Native {
    /// Opens GIO and asks for the service account once, so a device without the D-Bus method
    /// (or a manifest without the permission) shows the package as not available.
    fn open() -> Result<Native, String> {
        let gio = Gio::open()?;
        let authorization = gio.authorization(SETUP_TIMEOUT)?;
        Ok(Native { gio, authorization: Mutex::new(Some(authorization)) })
    }

    fn authorization(&self, run: &State, renew: bool) -> Result<String, VapixError> {
        let mut cached = self.authorization.lock().unwrap();
        if let (Some(value), false) = (cached.as_ref(), renew) {
            return Ok(value.clone());
        }
        if run.cancelled() {
            return Err(run_ended());
        }
        let value = self.gio.authorization(run.time_left()).map_err(|e| error(NO_ACCOUNT, format!("The camera gave no VAPIX service account: {e}")))?;
        *cached = Some(value.clone());
        Ok(value)
    }
}

impl Vapix for Native {
    fn request(&self, request: &Request, run: &State) -> Result<Response, VapixError> {
        let authorization = self.authorization(run, false)?;
        let answer = exchange(request, &authorization, run)?;
        if answer.status != 401 {
            return Ok(answer);
        }
        // The camera no longer accepts the account (it makes a new one now and then): ask once more.
        let authorization = self.authorization(run, true)?;
        exchange(request, &authorization, run)
    }
}

// ---- HTTP: one request, one connection ----

fn run_ended() -> VapixError {
    error(RUN_ENDED, "The run ended before the camera answered")
}

fn connection(what: &str, e: std::io::Error) -> VapixError {
    error(CONNECTION, format!("VAPIX at {ADDRESS}: {what}: {e}"))
}

fn waiting(e: &std::io::Error) -> bool {
    matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut | ErrorKind::Interrupted)
}

fn exchange(request: &Request, authorization: &str, run: &State) -> Result<Response, VapixError> {
    if run.cancelled() {
        return Err(run_ended());
    }
    let timeout = run.time_left().clamp(Duration::from_millis(1), SETUP_TIMEOUT);
    let mut stream = TcpStream::connect_timeout(&SocketAddr::from((ADDRESS, PORT)), timeout).map_err(|e| connection("no connection", e))?;
    stream.set_read_timeout(Some(STEP)).and_then(|_| stream.set_write_timeout(Some(STEP))).map_err(|e| connection("socket", e))?;
    let _ = stream.set_nodelay(true);

    let mut message = format!(
        "{} {} HTTP/1.1\r\nHost: {ADDRESS}\r\nAuthorization: {authorization}\r\nUser-Agent: {}\r\nAccept: */*\r\nConnection: close\r\n",
        request.method,
        request.path,
        crate::APP_NAME
    );
    if let Some((content_type, body)) = request.body {
        if !content_type.is_empty() {
            message.push_str(&format!("Content-Type: {content_type}\r\n"));
        }
        message.push_str(&format!("Content-Length: {}\r\n", body.len()));
    }
    message.push_str("\r\n");
    let mut message = message.into_bytes();
    if let Some((_, body)) = request.body {
        message.extend_from_slice(body);
    }

    let mut sent = 0;
    while sent < message.len() {
        if run.cancelled() {
            return Err(run_ended());
        }
        match stream.write(&message[sent..]) {
            Ok(0) => return Err(error(CONNECTION, format!("VAPIX at {ADDRESS}: the camera closed the connection"))),
            Ok(n) => sent += n,
            Err(e) if waiting(&e) => {}
            Err(e) => return Err(connection("sending", e)),
        }
    }
    drop(message);

    let mut parser = Parser::default();
    let mut chunk = vec![0u8; 16 * 1024];
    while !parser.done {
        if run.cancelled() {
            return Err(run_ended());
        }
        match stream.read(&mut chunk) {
            Ok(0) => {
                parser.end()?;
                break;
            }
            Ok(n) => parser.feed(&chunk[..n])?,
            Err(e) if waiting(&e) => {}
            Err(e) => return Err(connection("receiving", e)),
        }
    }
    let (status, content_type) = parser.head.unwrap_or_default();
    Ok(Response { status, content_type, body: parser.body })
}

/// How the end of the body is found.
enum Framing {
    /// Content-Length.
    Length(usize),
    /// Transfer-Encoding: chunked.
    Chunked(Chunk),
    /// Neither: the body ends when the camera closes the connection.
    Close,
}

enum Chunk {
    /// At the line with the chunk size.
    Size,
    /// Inside a chunk, with this many bytes to go.
    Data(usize),
    /// At the line end after a chunk.
    End,
    /// After the last chunk: optional trailer lines, then an empty line.
    Trailer,
}

/// Takes the response as it arrives and stops at its end or at the size limit.
struct Parser {
    /// Received and not yet used.
    buffer: Vec<u8>,
    /// Status and content type, once the header is complete.
    head: Option<(u32, String)>,
    framing: Framing,
    body: Vec<u8>,
    done: bool,
}

impl Default for Parser {
    fn default() -> Parser {
        Parser { buffer: Vec::new(), head: None, framing: Framing::Close, body: Vec::new(), done: false }
    }
}

fn find(data: &[u8], what: &[u8]) -> Option<usize> {
    data.windows(what.len()).position(|w| w == what)
}

fn bad_answer(what: &str) -> VapixError {
    error(BAD_ANSWER, format!("The camera's answer is not valid HTTP: {what}"))
}

fn too_large() -> VapixError {
    error(TOO_LARGE, format!("The answer is larger than {} MB", MAX_BODY / (1024 * 1024)))
}

impl Parser {
    fn feed(&mut self, data: &[u8]) -> Result<(), VapixError> {
        self.buffer.extend_from_slice(data);
        while self.head.is_none() {
            let Some(end) = find(&self.buffer, b"\r\n\r\n") else {
                if self.buffer.len() > MAX_HEAD {
                    return Err(bad_answer("the header is too long"));
                }
                return Ok(());
            };
            let head = String::from_utf8_lossy(&self.buffer[..end]).into_owned();
            self.buffer.drain(..end + 4);
            self.header(&head)?;
        }
        self.content()
    }

    /// Reads the status line and the header lines that say how the body is sent.
    fn header(&mut self, head: &str) -> Result<(), VapixError> {
        let mut lines = head.split("\r\n");
        let mut status_line = lines.next().unwrap_or("").splitn(3, ' ');
        let version = status_line.next().unwrap_or("");
        let status: u32 = status_line.next().and_then(|s| s.parse().ok()).filter(|s| (100..1000).contains(s)).ok_or_else(|| bad_answer("no status line"))?;
        if !version.starts_with("HTTP/1.") {
            return Err(bad_answer("no status line"));
        }
        if (100..200).contains(&status) {
            return Ok(()); // an interim answer (100 Continue): the real one follows
        }
        let (mut content_type, mut length, mut chunked) = (String::new(), None, false);
        for line in lines {
            let Some((name, value)) = line.split_once(':') else { continue };
            let value = value.trim();
            match name.trim().to_ascii_lowercase().as_str() {
                "content-type" => content_type = value.to_string(),
                "content-length" => length = Some(value.parse::<usize>().map_err(|_| bad_answer("Content-Length is not a number"))?),
                "transfer-encoding" => chunked = value.to_ascii_lowercase().contains("chunked"),
                _ => {}
            }
        }
        self.framing = match (status, chunked, length) {
            (204 | 304, _, _) => Framing::Length(0),
            (_, true, _) => Framing::Chunked(Chunk::Size),
            (_, false, Some(n)) if n > MAX_BODY => return Err(too_large()),
            (_, false, Some(n)) => Framing::Length(n),
            (_, false, None) => Framing::Close,
        };
        self.head = Some((status, content_type));
        Ok(())
    }

    /// Moves what has arrived of the body from the buffer to `body`.
    fn content(&mut self) -> Result<(), VapixError> {
        let Parser { buffer, framing, body, done, .. } = self;
        match framing {
            Framing::Length(n) => {
                let take = (*n - body.len()).min(buffer.len());
                body.extend(buffer.drain(..take));
                *done = body.len() == *n;
            }
            Framing::Close => body.append(buffer),
            Framing::Chunked(state) => {
                let mut at = 0;
                loop {
                    let rest = &buffer[at..];
                    match *state {
                        Chunk::Size => {
                            let Some(end) = find(rest, b"\r\n") else {
                                if rest.len() > 1024 {
                                    return Err(bad_answer("a chunk has no size"));
                                }
                                break;
                            };
                            // The size is a hexadecimal number; what follows a ";" is not for us.
                            let size = std::str::from_utf8(&rest[..end]).ok().and_then(|line| usize::from_str_radix(line.split(';').next().unwrap_or("").trim(), 16).ok());
                            let size = size.ok_or_else(|| bad_answer("a chunk has no size"))?;
                            if size > MAX_BODY - body.len().min(MAX_BODY) {
                                return Err(too_large());
                            }
                            at += end + 2;
                            *state = if size == 0 { Chunk::Trailer } else { Chunk::Data(size) };
                        }
                        Chunk::Data(left) => {
                            let take = left.min(rest.len());
                            if take == 0 {
                                break;
                            }
                            body.extend_from_slice(&rest[..take]);
                            at += take;
                            *state = if take == left { Chunk::End } else { Chunk::Data(left - take) };
                        }
                        Chunk::End => {
                            if rest.len() < 2 {
                                break;
                            }
                            if &rest[..2] != b"\r\n" {
                                return Err(bad_answer("a chunk does not end where it should"));
                            }
                            at += 2;
                            *state = Chunk::Size;
                        }
                        Chunk::Trailer => {
                            let Some(end) = find(rest, b"\r\n") else { break };
                            at += end + 2;
                            if end == 0 {
                                *done = true;
                                break;
                            }
                        }
                    }
                }
                buffer.drain(..at);
            }
        }
        if body.len() > MAX_BODY {
            return Err(too_large());
        }
        Ok(())
    }

    /// The camera closed the connection.
    fn end(&mut self) -> Result<(), VapixError> {
        match (&self.head, &self.framing) {
            (None, _) => Err(error(CONNECTION, format!("VAPIX at {ADDRESS}: the camera closed the connection without an answer"))),
            (Some(_), Framing::Close) => Ok(()),
            (Some(_), _) if self.done => Ok(()),
            (Some(_), _) => Err(error(CONNECTION, format!("VAPIX at {ADDRESS}: the camera closed the connection in the middle of the answer"))),
        }
    }
}

// ---- Canned answers, for work on a PC (`--dev`) ----

struct Fake;

impl Vapix for Fake {
    fn request(&self, request: &Request, _run: &State) -> Result<Response, VapixError> {
        let path = request.path.split('?').next().unwrap_or("");
        // A snapshot: a small gray JPEG picture, so byte calls (vapix.getBytes) can be tried.
        if path == "/axis-cgi/jpg/image.cgi" {
            return Ok(Response { status: 200, content_type: "image/jpeg".into(), body: include_bytes!("dev-snapshot.jpg").to_vec() });
        }
        let (status, content_type, body) = match path {
            "/axis-cgi/param.cgi" => (200, "text/plain", "root.Brand.Brand=AXIS\nroot.Brand.ProdShortName=AXIS P3265-V (fake)\n"),
            "/axis-cgi/basicdeviceinfo.cgi" if request.method == "POST" => (
                200,
                "application/json",
                "{\"apiVersion\":\"1.3\",\"data\":{\"propertyList\":{\"Brand\":\"AXIS\",\"ProdShortName\":\"AXIS P3265-V (fake)\",\"SerialNumber\":\"000000000000\",\"Version\":\"12.0.0\"}}}",
            ),
            _ => (404, "text/plain", "Not found (the stand-in on a PC knows /axis-cgi/param.cgi, /axis-cgi/jpg/image.cgi and a POST to /axis-cgi/basicdeviceinfo.cgi)\n"),
        };
        Ok(Response { status, content_type: content_type.into(), body: body.as_bytes().to_vec() })
    }
}

//! The http package, native side: HTTP requests to OTHER hosts (webhooks, chat notifications,
//! cloud REST APIs), through the camera's own libcurl. It sends data off the camera, to wherever
//! the script says: there is no list of allowed hosts.
//!
//! Nothing is linked. libcurl.so.4 is opened at start (dlopen); every signature and every number
//! is from the headers of the ACAP Native SDK (curl/curl.h, easy.h, multi.h of libcurl 8.12.1).
//! `socket`, `getifaddrs` and `freeifaddrs` come from the C library itself (libc.so.6).
//!
//! What this module enforces, whatever a script asks for:
//! - Only http and https: the URL is checked here, and curl is told the same (CURLOPT_PROTOCOLS_STR).
//! - Never this camera itself. Local services (this app's own API, the VAPIX service-account
//!   address 127.0.0.12) trust loopback, so 127.0.0.0/8, 0.0.0.0/8, ::1, ::, link-local
//!   (169.254.0.0/16, fe80::/10), "localhost" and every address of the device's own interfaces are
//!   refused. The check is made three times: on the text of the URL, on the addresses the host
//!   name resolves to (we resolve ourselves and hand curl only the allowed addresses,
//!   CURLOPT_RESOLVE), and, as the one that cannot be bypassed, on the address of every socket
//!   curl opens (CURLOPT_OPENSOCKETFUNCTION: curl asks us to create each socket and tells the
//!   peer address; for a refused address no socket is made, so not one packet leaves).
//! - Redirects are followed here, not by curl (CURLOPT_FOLLOWLOCATION stays off): each hop is a
//!   new transfer that passes the same checks. At most 5.
//! - Sizes: request body and answer 4 MB, 32 request header lines of 8 KB.
//! - Stop: the transfer runs on curl's multi interface in steps of 50 ms, and the name lookup
//!   in a thread of its own (this libcurl resolves names synchronously, which would block).
//! - No proxy (CURLOPT_PROXY ""), no cookies, no .netrc, a fresh curl handle per transfer: nothing
//!   of the host, of VAPIX or of an earlier call can reach a request.
//! - A login (`auth`) is answered here, not by curl: basic, or digest with MD5 or SHA-256. What a
//!   server asked for is kept for the run (`Logins`), so later calls log in with their first request.

use crate::bindings::host::http::client as wit;
use crate::glib;
use crate::http::json;
use crate::run::State;
use std::ffi::{c_char, c_int, c_long, c_uint, c_void, CStr, CString};
use std::net::{IpAddr, Ipv6Addr, ToSocketAddrs};
use std::sync::{mpsc, Arc};
use std::time::{Duration, Instant};

/// The largest request body and the largest answer. A run has 32 MB of memory.
const MAX_BODY: usize = 4 * 1024 * 1024;
/// Request headers: this many lines, each at most this long.
const MAX_HEADERS: usize = 32;
const MAX_HEADER: usize = 8 * 1024;
const MAX_URL: usize = 8 * 1024;
/// The headers of an answer: at most this many lines and bytes.
const MAX_ANSWER_HEADERS: usize = 100;
const MAX_ANSWER_HEAD: usize = 64 * 1024;
const DEFAULT_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_TIMEOUT_MS: u32 = 300_000;
/// The longest a streamed answer may take (the agent tunnel): a model can write for many minutes.
const MAX_STREAM_MS: u32 = 1_800_000;
const MAX_REDIRECTS: usize = 5;
/// A wait is cut into steps of this length, so Stop is noticed.
const STEP: Duration = Duration::from_millis(50);
const METHODS: [&str; 7] = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

const BAD_ARGUMENT: u32 = 1;
const BLOCKED: u32 = 2;
const DNS: u32 = 3;
const CONNECTION: u32 = 4;
const TLS: u32 = 5;
const TIMEOUT: u32 = 6;
const TOO_LARGE: u32 = 7;
const STOPPED: u32 = 8;
const REDIRECT: u32 = 9;
const BAD_ANSWER: u32 = 10;

pub struct HttpError {
    pub code: u32,
    pub message: String,
}

fn error(code: u32, message: impl Into<String>) -> HttpError {
    HttpError { code, message: message.into() }
}

/// A checked request: `build` has applied every rule that needs no network.
pub struct Request {
    pub method: String,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Option<Vec<u8>>,
    pub timeout: Duration,
    pub insecure: bool,
}

pub struct Response {
    pub status: u32,
    /// The URL that answered (the last one after redirects).
    pub url: String,
    /// Names in lower case, repeated headers joined.
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

pub trait Http: Send + Sync {
    /// Sends one request and follows its redirects. `stop` tells when to give up (the run is over).
    fn request(&self, request: &Request, stop: &dyn Fn() -> bool) -> Result<Response, HttpError>;
    /// Sends one request without following redirects and hands the body to `sink` piece by piece,
    /// as it arrives, each time with the status of the answer. `sink` returns false to end the
    /// transfer. Returns the status. For the editor's agent tunnel, not for scripts.
    fn stream(&self, request: &Request, stop: &dyn Fn() -> bool, sink: &mut dyn FnMut(u32, &[u8]) -> bool) -> Result<u32, HttpError>;
}

/// What a run holds of this package.
pub type Handle = Arc<dyn Http>;

/// Opens the package: libcurl on the camera, or canned answers for work on a PC.
pub fn open(dev: bool) -> Result<Handle, String> {
    if dev {
        return Ok(Arc::new(Fake));
    }
    Ok(Arc::new(Native::open()?))
}

// ---- The script-facing functions (the WIT interface), on the state of a run ----

/// What a script handed over, before the checks.
#[derive(Default)]
struct Input {
    method: Option<String>,
    url: String,
    headers: Option<Vec<(String, String)>>,
    body: Option<wit::Body>,
    /// The content type of `http.post`; it wins over a Content-Type in `headers`.
    content_type: Option<String>,
    timeout_ms: Option<u32>,
    insecure: Option<bool>,
    auth: Option<wit::Auth>,
}

impl From<wit::Options> for Input {
    fn from(o: wit::Options) -> Input {
        Input { method: o.method, url: o.url, headers: o.headers, body: o.body, content_type: None, timeout_ms: o.timeout_ms, insecure: o.insecure, auth: o.auth }
    }
}

fn is(name: &str, other: &str) -> bool {
    name.eq_ignore_ascii_case(other)
}

/// A header value may hold anything but control characters (a line break would add a header
/// line or a second request). Tab is allowed.
fn value_ok(value: &str) -> bool {
    !value.bytes().any(|b| (b < 0x20 && b != b'\t') || b == 0x7f)
}

fn build(input: Input) -> Result<(Request, Option<Login>), HttpError> {
    let bad = |message: String| Err(error(BAD_ARGUMENT, message));
    target(&input.url)?;
    let login = match input.auth {
        None => None,
        Some(auth) => {
            let kind = match auth.type_.as_deref().map(str::to_ascii_lowercase).as_deref() {
                None | Some("auto") => Kind::Auto,
                Some("digest") => Kind::Digest,
                Some("basic") => Kind::Basic,
                Some(_) => return bad("auth.type must be \"auto\", \"digest\" or \"basic\"".into()),
            };
            if auth.user.is_empty() || !value_ok(&auth.user) || !value_ok(&auth.password) {
                return bad("auth.user must not be empty, and user and password must not contain control characters".into());
            }
            if input.headers.iter().flatten().any(|(name, _)| is(name, "authorization")) {
                return bad("Give either `auth` or an Authorization header, not both".into());
            }
            Some(Login { user: auth.user, password: auth.password, kind })
        }
    };
    let method = input.method.unwrap_or_else(|| "GET".into()).to_ascii_uppercase();
    if !METHODS.contains(&method.as_str()) {
        return bad(format!("The method must be one of {}", METHODS.join(", ")));
    }
    let mut headers = input.headers.unwrap_or_default();
    if let Some(content_type) = input.content_type {
        headers.retain(|(name, _)| !is(name, "content-type"));
        if !content_type.is_empty() {
            headers.push(("Content-Type".into(), content_type));
        }
    }
    if headers.len() > MAX_HEADERS {
        return bad(format!("Too many headers: at most {MAX_HEADERS}"));
    }
    for (name, value) in &headers {
        let token = |b: u8| b.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&b);
        if name.is_empty() || !name.bytes().all(token) {
            return bad(format!("{name:?} is not a header name: letters, digits and \"-\" only"));
        }
        if !value_ok(value) {
            return bad(format!("The header {name} must not contain line breaks or control characters"));
        }
        if name.len() + value.len() + 2 > MAX_HEADER {
            return bad(format!("The header {name} is longer than {} KB", MAX_HEADER / 1024));
        }
        if is(name, "content-length") || is(name, "transfer-encoding") {
            return bad(format!("The header {name} is set by the camera and cannot be given"));
        }
    }
    let body = match input.body {
        None => None,
        Some(body) => {
            let (bytes, kind) = match body {
                wit::Body::Text(text) => (text.into_bytes(), "text/plain; charset=utf-8"),
                wit::Body::Bytes(bytes) => (bytes, "application/octet-stream"),
            };
            if bytes.len() > MAX_BODY {
                return Err(error(TOO_LARGE, format!("The request body is larger than {} MB", MAX_BODY / (1024 * 1024))));
            }
            if method == "GET" || method == "HEAD" {
                return bad(format!("A {method} request has no body"));
            }
            if !headers.iter().any(|(name, _)| is(name, "content-type")) {
                headers.push(("Content-Type".into(), kind.into()));
            }
            Some(bytes)
        }
    };
    let timeout = match input.timeout_ms {
        None | Some(0) => DEFAULT_TIMEOUT,
        Some(ms) if ms > MAX_TIMEOUT_MS => return bad(format!("timeoutMs must be at most {MAX_TIMEOUT_MS} (5 minutes)")),
        Some(ms) => Duration::from_millis(ms as u64),
    };
    Ok((Request { method, url: input.url, headers, body, timeout, insecure: input.insecure.unwrap_or(false) }, login))
}

fn send(state: &mut State, input: Input) -> Result<Response, wit::Error> {
    let wit_error = |e: HttpError| wit::Error { code: e.code, message: e.message };
    let handle = state.packages.http.clone().ok_or_else(|| wit::Error { code: 0, message: "http is not available on this device".into() })?;
    let (mut request, login) = build(input).map_err(wit_error)?;
    let Some(login) = login else { return handle.request(&request, &|| state.cancelled()).map_err(wit_error) };
    let mut logins = std::mem::take(&mut state.http_logins);
    let result = authorized(&*handle, &mut request, &login, &mut logins, &|| state.cancelled());
    state.http_logins = logins;
    result.map_err(wit_error)
}

// ---- Logging in: basic and digest (RFC 7617, RFC 7616 and the older RFC 2617) ----

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Auto,
    Digest,
    Basic,
}

/// The `auth` of a request, checked.
struct Login {
    user: String,
    password: String,
    kind: Kind,
}

/// What a server asked for with "WWW-Authenticate: Digest ...".
#[derive(Clone)]
struct Challenge {
    realm: String,
    nonce: String,
    opaque: Option<String>,
    /// As the server wrote it ("MD5", "SHA-256", with "-sess" or not); None when it named none (MD5).
    algorithm: Option<String>,
    sha256: bool,
    session: bool,
    /// The server offers qop "auth" (a server of the old RFC 2069 offers none).
    qop: bool,
    /// The nonce before this one was too old: the password was not wrong.
    stale: bool,
}

/// How to log in at a server.
#[derive(Clone)]
enum Scheme {
    Basic,
    /// The challenge and how many requests have used its nonce.
    Digest(Challenge, u32),
}

/// The logins a run has learned, by server and user: with them a later call logs in with its
/// first request. Dropped with the run.
#[derive(Default)]
pub struct Logins(Vec<(String, Scheme)>);

impl Logins {
    const MAX: usize = 16;
    fn at(&mut self, key: &str) -> Option<&mut Scheme> {
        self.0.iter_mut().find(|(k, _)| k == key).map(|(_, scheme)| scheme)
    }
    fn remove(&mut self, key: &str) {
        self.0.retain(|(k, _)| k != key);
    }
    fn put(&mut self, key: &str, scheme: Scheme) {
        self.remove(key);
        if self.0.len() >= Self::MAX {
            self.0.remove(0);
        }
        self.0.push((key.to_string(), scheme));
    }
}

/// The challenges of a WWW-Authenticate value as (scheme, parameters), names in lower case. One
/// value can hold several challenges, and several header lines arrive joined with ", ".
fn challenges(value: &str) -> Vec<(String, Vec<(String, String)>)> {
    let bytes = value.as_bytes();
    let mut list: Vec<(String, Vec<(String, String)>)> = Vec::new();
    let mut i = 0;
    let token_end = |mut i: usize| {
        while i < bytes.len() && !matches!(bytes[i], b' ' | b'\t' | b',' | b'=') {
            i += 1;
        }
        i
    };
    while i < bytes.len() {
        if matches!(bytes[i], b' ' | b'\t' | b',') {
            i += 1;
            continue;
        }
        let end = token_end(i);
        let word = value[i..end].to_ascii_lowercase();
        let mut after = end;
        while after < bytes.len() && matches!(bytes[after], b' ' | b'\t') {
            after += 1;
        }
        if after >= bytes.len() || bytes[after] != b'=' || word.is_empty() {
            // A word without "=" starts a challenge: its scheme.
            if !word.is_empty() {
                list.push((word, Vec::new()));
            }
            i = end.max(i + 1);
            continue;
        }
        // name = value, the value quoted or not.
        i = after + 1;
        while i < bytes.len() && matches!(bytes[i], b' ' | b'\t') {
            i += 1;
        }
        let mut text = Vec::new();
        if i < bytes.len() && bytes[i] == b'"' {
            i += 1;
            while i < bytes.len() && bytes[i] != b'"' {
                if bytes[i] == b'\\' && i + 1 < bytes.len() {
                    i += 1;
                }
                text.push(bytes[i]);
                i += 1;
            }
            i += 1;
        } else {
            while i < bytes.len() && bytes[i] != b',' {
                text.push(bytes[i]);
                i += 1;
            }
        }
        if let Some((_, parameters)) = list.last_mut() {
            parameters.push((word, String::from_utf8_lossy(&text).trim().to_string()));
        }
    }
    list
}

/// The login to try after a 401 with this WWW-Authenticate: the strongest digest we can answer,
/// or basic when the script allows it.
fn choose(offered: &str, kind: Kind) -> Option<Scheme> {
    let all = challenges(offered);
    let mut best: Option<Challenge> = None;
    for (_, parameters) in all.iter().filter(|(scheme, _)| scheme == "digest") {
        let of = |name: &str| parameters.iter().find(|(n, _)| n == name).map(|(_, v)| v.clone());
        let algorithm = of("algorithm");
        let upper = algorithm.clone().unwrap_or_else(|| "MD5".into()).to_ascii_uppercase();
        let (base, session) = match upper.strip_suffix("-SESS") {
            Some(base) => (base, true),
            None => (upper.as_str(), false),
        };
        let sha256 = match base {
            "MD5" => false,
            "SHA-256" => true,
            _ => continue,
        };
        let qop = of("qop");
        let auth = qop.as_deref().is_some_and(|q| q.split(',').any(|part| part.trim().eq_ignore_ascii_case("auth")));
        // Only "auth-int" (the body is signed too) is not answered here.
        if qop.as_deref().is_some_and(|q| !q.trim().is_empty()) && !auth {
            continue;
        }
        let (Some(realm), Some(nonce)) = (of("realm"), of("nonce")) else { continue };
        let opaque = of("opaque");
        if !value_ok(&realm) || !value_ok(&nonce) || opaque.as_deref().is_some_and(|o| !value_ok(o)) || algorithm.as_deref().is_some_and(|a| !a.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')) {
            continue;
        }
        let stale = of("stale").is_some_and(|s| s.eq_ignore_ascii_case("true"));
        if best.as_ref().is_none_or(|b| sha256 && !b.sha256) {
            best = Some(Challenge { realm, nonce, opaque, algorithm, sha256, session, qop: auth, stale });
        }
    }
    match kind {
        Kind::Basic => Some(Scheme::Basic),
        Kind::Digest => best.map(|c| Scheme::Digest(c, 0)),
        Kind::Auto => best.map(|c| Scheme::Digest(c, 0)).or_else(|| all.iter().any(|(scheme, _)| scheme == "basic").then_some(Scheme::Basic)),
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// MD5 (RFC 1321), which digest logins of most devices still use. Not for anything else.
fn md5(data: &[u8]) -> [u8; 16] {
    const SHIFT: [u32; 16] = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
    let mut state: [u32; 4] = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
    let mut message = data.to_vec();
    message.push(0x80);
    while message.len() % 64 != 56 {
        message.push(0);
    }
    message.extend_from_slice(&((data.len() as u64).wrapping_mul(8)).to_le_bytes());
    for block in message.chunks_exact(64) {
        let mut words = [0u32; 16];
        for (word, four) in words.iter_mut().zip(block.chunks_exact(4)) {
            *word = u32::from_le_bytes([four[0], four[1], four[2], four[3]]);
        }
        let [mut a, mut b, mut c, mut d] = state;
        for i in 0..64usize {
            let (f, g) = match i / 16 {
                0 => ((b & c) | (!b & d), i),
                1 => ((d & b) | (!d & c), (5 * i + 1) % 16),
                2 => (b ^ c ^ d, (3 * i + 5) % 16),
                _ => (c ^ (b | !d), (7 * i) % 16),
            };
            // The constant of step i: the first 32 bits of the fraction of |sin(i + 1)|.
            let k = (((i + 1) as f64).sin().abs() * 4294967296.0) as u32;
            let sum = f.wrapping_add(a).wrapping_add(k).wrapping_add(words[g]);
            a = d;
            d = c;
            c = b;
            b = b.wrapping_add(sum.rotate_left(SHIFT[(i / 16) * 4 + i % 4]));
        }
        for (s, v) in state.iter_mut().zip([a, b, c, d]) {
            *s = s.wrapping_add(v);
        }
    }
    let mut out = [0u8; 16];
    for (four, s) in out.chunks_exact_mut(4).zip(state) {
        four.copy_from_slice(&s.to_le_bytes());
    }
    out
}

/// The path and query of a URL, as the request line has it: what a digest signs.
fn request_uri(url: &str) -> &str {
    let rest = url.split_once("://").map_or(url, |(_, rest)| rest);
    let rest = rest.split('#').next().unwrap_or(rest);
    match rest.find(['/', '?']) {
        Some(at) if rest.as_bytes()[at] == b'/' => &rest[at..],
        _ => "/",
    }
}

/// The Authorization value that answers a digest challenge. `count` is how often the nonce has
/// been used with this one, `cnonce` our own random text.
fn digest(login: &Login, challenge: &Challenge, method: &str, uri: &str, count: u32, cnonce: &str) -> String {
    use sha2::Digest;
    let hash = |text: String| if challenge.sha256 { hex(&sha2::Sha256::digest(text.as_bytes())) } else { hex(&md5(text.as_bytes())) };
    let quoted = |text: &str| text.replace('\\', "\\\\").replace('"', "\\\"");
    let mut ha1 = hash(format!("{}:{}:{}", login.user, challenge.realm, login.password));
    if challenge.session {
        ha1 = hash(format!("{ha1}:{}:{cnonce}", challenge.nonce));
    }
    let ha2 = hash(format!("{method}:{uri}"));
    let nc = format!("{count:08x}");
    let response = if challenge.qop { hash(format!("{ha1}:{}:{nc}:{cnonce}:auth:{ha2}", challenge.nonce)) } else { hash(format!("{ha1}:{}:{ha2}", challenge.nonce)) };
    let mut value = format!("Digest username=\"{}\", realm=\"{}\", nonce=\"{}\", uri=\"{}\", response=\"{response}\"", quoted(&login.user), quoted(&challenge.realm), quoted(&challenge.nonce), quoted(uri));
    if let Some(algorithm) = &challenge.algorithm {
        value.push_str(&format!(", algorithm={algorithm}"));
    }
    if let Some(opaque) = &challenge.opaque {
        value.push_str(&format!(", opaque=\"{}\"", quoted(opaque)));
    }
    if challenge.qop {
        value.push_str(&format!(", qop=auth, nc={nc}, cnonce=\"{cnonce}\""));
    }
    value
}

fn base64(data: &[u8]) -> String {
    const ABC: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for three in data.chunks(3) {
        let n = (three[0] as u32) << 16 | (*three.get(1).unwrap_or(&0) as u32) << 8 | *three.get(2).unwrap_or(&0) as u32;
        out.push(ABC[(n >> 18) as usize & 63] as char);
        out.push(ABC[(n >> 12) as usize & 63] as char);
        out.push(if three.len() > 1 { ABC[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if three.len() > 2 { ABC[n as usize & 63] as char } else { '=' });
    }
    out
}

/// Sends a request with a login. A server we know gets the login with the first request; any
/// other is asked first, and its 401 says how to log in. A 401 that stays (wrong password) is
/// the answer. Redirects are followed below this, where the login never goes to another host.
fn authorized(http: &dyn Http, request: &mut Request, login: &Login, logins: &mut Logins, stop: &dyn Fn() -> bool) -> Result<Response, HttpError> {
    let to = target(&request.url)?;
    let key = format!("{}://{}:{}\n{}", if to.https { "https" } else { "http" }, to.host, to.port, login.user);
    let plain = request.headers.clone();
    let uri = request_uri(&request.url).to_string();
    if login.kind == Kind::Basic {
        logins.put(&key, Scheme::Basic);
    }
    // The challenge in use came with this call, so a 401 to it is a wrong password.
    let mut fresh = false;
    for round in 0.. {
        request.headers = plain.clone();
        let sent = match logins.at(&key) {
            None => None,
            Some(Scheme::Basic) => {
                request.headers.push(("Authorization".into(), format!("Basic {}", base64(format!("{}:{}", login.user, login.password).as_bytes()))));
                Some(true)
            }
            Some(Scheme::Digest(challenge, count)) => {
                *count += 1;
                let mut random = [0u8; 8];
                crate::run::os_random(&mut random);
                request.headers.push(("Authorization".into(), digest(login, challenge, &request.method, &uri, *count, &hex(&random))));
                Some(false)
            }
        };
        let response = http.request(request, stop)?;
        if response.status != 401 {
            return Ok(response);
        }
        let offered = response.headers.iter().find(|(name, _)| name == "www-authenticate").map_or("", |(_, value)| value.as_str());
        let next = choose(offered, login.kind);
        let give_up = match (&next, sent) {
            (None, _) => true,
            (Some(Scheme::Basic), Some(was_basic)) => was_basic,
            (Some(Scheme::Digest(challenge, _)), Some(_)) => fresh && !challenge.stale,
            (Some(_), None) => false,
        };
        match next {
            Some(scheme) if !give_up && round < 2 => logins.put(&key, scheme),
            _ => {
                logins.remove(&key);
                return Ok(response);
            }
        }
        fresh = true;
    }
    unreachable!()
}

fn text(r: Response) -> wit::Response {
    // Bytes that are not UTF-8 become the replacement character.
    let body = String::from_utf8(r.body).unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned());
    wit::Response { status: r.status, url: r.url, headers: r.headers, body }
}

fn bytes(r: Response) -> wit::BytesResponse {
    wit::BytesResponse { status: r.status, url: r.url, headers: r.headers, bytes: r.body }
}

impl wit::Host for State {
    fn get(&mut self, url: String, headers: Option<wit::Headers>) -> Result<wit::Response, wit::Error> {
        send(self, Input { url, headers, ..Default::default() }).map(text)
    }
    fn get_bytes(&mut self, url: String, headers: Option<wit::Headers>) -> Result<wit::BytesResponse, wit::Error> {
        send(self, Input { url, headers, ..Default::default() }).map(bytes)
    }
    fn post(&mut self, url: String, body: wit::Body, content_type: String, headers: Option<wit::Headers>) -> Result<wit::Response, wit::Error> {
        send(self, Input { method: Some("POST".into()), url, headers, body: Some(body), content_type: Some(content_type), ..Default::default() }).map(text)
    }
    fn request(&mut self, options: wit::Options) -> Result<wit::Response, wit::Error> {
        send(self, options.into()).map(text)
    }
    fn request_bytes(&mut self, options: wit::Options) -> Result<wit::BytesResponse, wit::Error> {
        send(self, options.into()).map(bytes)
    }
}

// ---- Where a URL goes, and where it may not go ----

/// The part of a URL that decides where the connection goes.
#[derive(PartialEq)]
struct Target {
    https: bool,
    /// Lower case, an IPv6 address without its brackets.
    host: String,
    port: u16,
}

/// Reads scheme, host and port of a URL and refuses everything that is not plain http or https.
fn target(url: &str) -> Result<Target, HttpError> {
    let bad = |message: &str| Err(error(BAD_ARGUMENT, message));
    if url.len() > MAX_URL {
        return bad("The URL is too long");
    }
    let lower = url.get(..8).unwrap_or(url).to_ascii_lowercase();
    let (https, rest) = if lower.starts_with("https://") {
        (true, &url[8..])
    } else if lower.starts_with("http://") {
        (false, &url[7..])
    } else {
        return bad("The URL must start with \"http://\" or \"https://\"");
    };
    if url.bytes().any(|b| b <= 0x20 || b >= 0x7f || b == b'\\') {
        return bad("The URL must not contain spaces, control characters, \"\\\" or characters outside ASCII: percent-encode them");
    }
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    // What stands before the last "@" is a user name and password, not the host.
    let host_port = authority.rsplit('@').next().unwrap_or("");
    let (host, port) = if let Some(inner) = host_port.strip_prefix('[') {
        let Some((host, after)) = inner.split_once(']') else { return bad("The URL has no valid host") };
        if host.parse::<Ipv6Addr>().is_err() {
            return bad("The URL has no valid host");
        }
        match after.strip_prefix(':') {
            Some(port) => (host, port),
            None if after.is_empty() => (host, ""),
            None => return bad("The URL has no valid host"),
        }
    } else {
        let (host, port) = host_port.split_once(':').unwrap_or((host_port, ""));
        if host.is_empty() || !host.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.' || b == b'_') {
            return bad("The URL has no valid host");
        }
        (host, port)
    };
    let port = match port {
        "" => {
            if https {
                443
            } else {
                80
            }
        }
        p => match p.parse::<u16>() {
            Ok(n) if n > 0 && p.bytes().all(|b| b.is_ascii_digit()) => n,
            _ => return bad("The URL has no valid port"),
        },
    };
    Ok(Target { https, host: host.to_ascii_lowercase(), port })
}

/// Why an address is the camera itself, if it is.
fn local(ip: IpAddr, own: &[IpAddr]) -> Option<&'static str> {
    // An IPv4 address written as IPv6 (::ffff:127.0.0.1, ::127.0.0.1) is judged as IPv4.
    let ip = match ip {
        IpAddr::V6(v6) if v6 != Ipv6Addr::LOCALHOST && !v6.is_unspecified() => v6.to_ipv4().map(IpAddr::V4).unwrap_or(ip),
        other => other,
    };
    let reason = match ip {
        IpAddr::V4(v4) if v4.is_loopback() => "loopback",
        // 0.0.0.0 reaches the machine itself on Linux; the rest of 0.0.0.0/8 is not an address of a host.
        IpAddr::V4(v4) if v4.octets()[0] == 0 => "the unspecified address",
        IpAddr::V4(v4) if v4.is_link_local() => "link-local",
        IpAddr::V6(v6) if v6 == Ipv6Addr::LOCALHOST => "loopback",
        IpAddr::V6(v6) if v6.is_unspecified() => "the unspecified address",
        IpAddr::V6(v6) if v6.segments()[0] & 0xffc0 == 0xfe80 => "link-local",
        other if own.contains(&other) => "an address of this camera",
        _ => return None,
    };
    Some(reason)
}

fn blocked(what: &str, reason: &str) -> HttpError {
    error(BLOCKED, format!("{what} is this camera itself ({reason}). The http package calls other hosts only: use the vapix package for the camera's own API."))
}

/// The check on the text of the URL: a name or a written address that means this camera.
fn check_host(target: &Target, own: &[IpAddr]) -> Result<(), HttpError> {
    let name = target.host.trim_end_matches('.');
    if name == "localhost" || name.ends_with(".localhost") {
        return Err(blocked(&target.host, "localhost"));
    }
    match target.host.parse::<IpAddr>().ok().and_then(|ip| local(ip, own)) {
        Some(reason) => Err(blocked(&target.host, reason)),
        None => Ok(()),
    }
}

fn stopped() -> HttpError {
    error(STOPPED, "The run was stopped before the answer came")
}

fn timed_out() -> HttpError {
    error(TIMEOUT, "No answer in time")
}

/// The addresses of a host that may be called. The lookup (getaddrinfo) cannot be interrupted,
/// so it runs in a thread of its own; on Stop or timeout the thread is left to finish alone.
fn resolve(target: &Target, own: &[IpAddr], stop: &dyn Fn() -> bool, deadline: Instant) -> Result<Vec<IpAddr>, HttpError> {
    if let Ok(ip) = target.host.parse::<IpAddr>() {
        return Ok(vec![ip]);
    }
    // A lookup cannot be interrupted, so one that is given up (timeout, Stop) leaves its thread
    // behind until the resolver answers. Their number is bounded, or a script that loops on a dead
    // name server could use up the device's threads.
    static WAITING: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    const MAX_WAITING: usize = 8;
    if WAITING.fetch_add(1, std::sync::atomic::Ordering::SeqCst) >= MAX_WAITING {
        WAITING.fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
        return Err(error(DNS, format!("Too many name lookups are still waiting for an answer: {} was not looked up", target.host)));
    }
    let (tx, rx) = mpsc::channel();
    let (host, port) = (target.host.clone(), target.port);
    std::thread::Builder::new()
        .name("http-dns".into())
        .spawn(move || {
            let _ = tx.send((host.as_str(), port).to_socket_addrs().map(|list| list.map(|a| a.ip()).collect::<Vec<_>>()));
            WAITING.fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
        })
        .inspect_err(|_| {
            WAITING.fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
        })
        .map_err(|e| error(CONNECTION, format!("Cannot look up {}: {e}", target.host)))?;
    let found = loop {
        if stop() {
            return Err(stopped());
        }
        if Instant::now() >= deadline {
            return Err(error(TIMEOUT, format!("No answer in time: looking up {} took too long", target.host)));
        }
        match rx.recv_timeout(STEP) {
            Ok(result) => break result,
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => return Err(error(DNS, format!("The host name {} could not be looked up", target.host))),
        }
    };
    let mut all = found.map_err(|e| error(DNS, format!("The host name {} was not found: {e}", target.host)))?;
    all.dedup();
    if all.is_empty() {
        return Err(error(DNS, format!("The host name {} was not found", target.host)));
    }
    // A name that points at the camera itself is refused, also when it has other addresses too.
    if let Some((ip, reason)) = all.iter().find_map(|ip| local(*ip, own).map(|r| (*ip, r))) {
        return Err(blocked(&format!("{} ({ip})", target.host), reason));
    }
    Ok(all)
}

/// The header lines of an answer as (name in lower case, value); repeated names are joined.
fn answer_headers(lines: &[Vec<u8>]) -> Vec<(String, String)> {
    let mut headers: Vec<(String, String)> = Vec::new();
    for line in lines {
        let line = String::from_utf8_lossy(line);
        let Some((name, value)) = line.split_once(':') else { continue };
        let (name, value) = (name.trim().to_ascii_lowercase(), value.trim());
        match headers.iter_mut().find(|(n, _)| *n == name) {
            Some((_, joined)) => {
                joined.push_str(", ");
                joined.push_str(value);
            }
            None => headers.push((name, value.to_string())),
        }
    }
    headers
}

/// One request of a chain of redirects.
struct Hop<'a> {
    url: &'a str,
    method: &'a str,
    headers: &'a [(String, String)],
    body: Option<&'a [u8]>,
}

/// What follows an answer: the redirect to take, or nothing (the answer is the result).
/// 301, 302: a POST goes on as GET, as browsers do. 303: everything but HEAD goes on as GET.
/// 307, 308: the same request again. Headers that carry a secret do not go to another host.
fn next_hop(status: u32, location: Option<String>, from: &Target, method: &mut String, headers: &mut Vec<(String, String)>, has_body: &mut bool) -> Result<Option<(String, Target)>, HttpError> {
    let Some(url) = location.filter(|_| matches!(status, 301 | 302 | 303 | 307 | 308)) else { return Ok(None) };
    let to = target(&url).map_err(|e| error(REDIRECT, format!("The server redirects to an address that cannot be called ({}): {}", clip(&url), e.message)))?;
    let to_get = match status {
        301 | 302 => method == "POST",
        303 => method != "HEAD" && method != "GET",
        _ => false,
    };
    if to_get {
        *method = "GET".into();
        *has_body = false;
        headers.retain(|(name, _)| !is(name, "content-type"));
    }
    if to != *from {
        headers.retain(|(name, _)| !is(name, "authorization") && !is(name, "cookie") && !is(name, "proxy-authorization"));
    }
    Ok(Some((url, to)))
}

fn clip(text: &str) -> String {
    if text.len() > 200 {
        // The cut must fall between characters: the text comes from a server and may hold any.
        let mut end = 200;
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        format!("{}...", &text[..end])
    } else {
        text.to_string()
    }
}

// ---- libcurl ----

// CURLoption = type base + number (curl.h: CURLOPT(name, type, number)).
const LONG: c_int = 0; // CURLOPTTYPE_LONG
const POINTER: c_int = 10000; // CURLOPTTYPE_OBJECTPOINT (also STRINGPOINT, SLISTPOINT, CBPOINT)
const FUNCTION: c_int = 20000; // CURLOPTTYPE_FUNCTIONPOINT
const OFF_T: c_int = 30000; // CURLOPTTYPE_OFF_T
const CURLOPT_WRITEDATA: c_int = POINTER + 1;
const CURLOPT_URL: c_int = POINTER + 2;
const CURLOPT_PROXY: c_int = POINTER + 4;
const CURLOPT_ERRORBUFFER: c_int = POINTER + 10;
const CURLOPT_WRITEFUNCTION: c_int = FUNCTION + 11;
const CURLOPT_POSTFIELDS: c_int = POINTER + 15;
const CURLOPT_USERAGENT: c_int = POINTER + 18;
const CURLOPT_HTTPHEADER: c_int = POINTER + 23;
const CURLOPT_HEADERDATA: c_int = POINTER + 29;
const CURLOPT_CUSTOMREQUEST: c_int = POINTER + 36;
const CURLOPT_NOBODY: c_int = LONG + 44;
const CURLOPT_POST: c_int = LONG + 47;
const CURLOPT_FOLLOWLOCATION: c_int = LONG + 52;
const CURLOPT_SSL_VERIFYPEER: c_int = LONG + 64;
const CURLOPT_CAINFO: c_int = POINTER + 65;
const CURLOPT_HEADERFUNCTION: c_int = FUNCTION + 79;
const CURLOPT_SSL_VERIFYHOST: c_int = LONG + 81;
const CURLOPT_NOSIGNAL: c_int = LONG + 99;
const CURLOPT_MAXFILESIZE_LARGE: c_int = OFF_T + 117;
const CURLOPT_POSTFIELDSIZE_LARGE: c_int = OFF_T + 120;
const CURLOPT_TIMEOUT_MS: c_int = LONG + 155;
const CURLOPT_OPENSOCKETFUNCTION: c_int = FUNCTION + 163;
const CURLOPT_OPENSOCKETDATA: c_int = POINTER + 164;
const CURLOPT_NOPROXY: c_int = POINTER + 177;
const CURLOPT_RESOLVE: c_int = POINTER + 203;
const CURLOPT_PROTOCOLS_STR: c_int = POINTER + 318;
const CURLOPT_QUICK_EXIT: c_int = LONG + 322;
// CURLINFO = type base + number.
const CURLINFO_RESPONSE_CODE: c_int = 0x200000 + 2; // CURLINFO_LONG
const CURLINFO_REDIRECT_URL: c_int = 0x100000 + 31; // CURLINFO_STRING
const CURLINFO_CAINFO: c_int = 0x100000 + 61;
const CURLINFO_CAPATH: c_int = 0x100000 + 62;
// CURLcode.
const CURLE_OK: c_int = 0;
const CURLE_UNSUPPORTED_PROTOCOL: c_int = 1;
const CURLE_URL_MALFORMAT: c_int = 3;
const CURLE_COULDNT_RESOLVE_HOST: c_int = 6;
const CURLE_COULDNT_CONNECT: c_int = 7;
const CURLE_WEIRD_SERVER_REPLY: c_int = 8;
const CURLE_HTTP2: c_int = 16;
const CURLE_PARTIAL_FILE: c_int = 18;
const CURLE_WRITE_ERROR: c_int = 23;
const CURLE_OPERATION_TIMEDOUT: c_int = 28;
const CURLE_SSL_CONNECT_ERROR: c_int = 35;
const CURLE_GOT_NOTHING: c_int = 52;
const CURLE_SEND_ERROR: c_int = 55;
const CURLE_RECV_ERROR: c_int = 56;
const CURLE_SSL_CERTPROBLEM: c_int = 58;
const CURLE_SSL_CIPHER: c_int = 59;
const CURLE_PEER_FAILED_VERIFICATION: c_int = 60;
const CURLE_BAD_CONTENT_ENCODING: c_int = 61;
const CURLE_FILESIZE_EXCEEDED: c_int = 63;
const CURLE_SSL_CACERT_BADFILE: c_int = 77;
const CURLE_SSL_ISSUER_ERROR: c_int = 83;
const CURLE_SSL_PINNEDPUBKEYNOTMATCH: c_int = 90;
const CURLE_SSL_INVALIDCERTSTATUS: c_int = 91;
const CURLE_HTTP2_STREAM: c_int = 92;
/// CURL_ERROR_SIZE.
const ERROR_SIZE: usize = 256;
/// CURL_GLOBAL_DEFAULT: CURL_GLOBAL_SSL (1<<0) | CURL_GLOBAL_WIN32 (1<<1).
const CURL_GLOBAL_DEFAULT: c_long = 3;
/// CURLMSG_DONE.
const CURLMSG_DONE: c_int = 1;
/// CURL_SOCKET_BAD.
const SOCKET_BAD: c_int = -1;
// The C library (bits/socket.h, bits/socket_type.h).
const AF_INET: c_int = 2;
const AF_INET6: c_int = 10;
const SOCK_CLOEXEC: c_int = 0o2000000;

type Easy = *mut c_void;
type Multi = *mut c_void;
type Slist = *mut c_void;

/// struct CURLMsg (multi.h).
#[repr(C)]
struct CurlMsg {
    msg: c_int,
    easy: Easy,
    data: CurlMsgData,
}
#[repr(C)]
union CurlMsgData {
    whatever: *mut c_void,
    result: c_int,
}

/// struct curl_sockaddr (curl.h). `addr` is a struct sockaddr that goes on for `addrlen` bytes.
#[repr(C)]
struct CurlSockaddr {
    family: c_int,
    socktype: c_int,
    protocol: c_int,
    addrlen: c_uint,
    addr: [u8; 0],
}

/// struct ifaddrs (ifaddrs.h).
#[repr(C)]
struct IfAddrs {
    next: *mut IfAddrs,
    name: *mut c_char,
    flags: c_uint,
    addr: *const u8,
    netmask: *const u8,
    ifu: *const u8,
    data: *mut c_void,
}

/// The address in a struct sockaddr of `len` bytes: sockaddr_in (family, port, 4 bytes) or
/// sockaddr_in6 (family, port, flow, 16 bytes).
unsafe fn sockaddr_ip(addr: *const u8, len: usize) -> Option<IpAddr> {
    if addr.is_null() || len < 2 {
        return None;
    }
    let family = u16::from_ne_bytes([*addr, *addr.add(1)]) as c_int;
    if family == AF_INET && len >= 8 {
        let mut b = [0u8; 4];
        std::ptr::copy_nonoverlapping(addr.add(4), b.as_mut_ptr(), 4);
        Some(IpAddr::from(b))
    } else if family == AF_INET6 && len >= 24 {
        let mut b = [0u8; 16];
        std::ptr::copy_nonoverlapping(addr.add(8), b.as_mut_ptr(), 16);
        Some(IpAddr::from(b))
    } else {
        None
    }
}

/// What the callbacks of one transfer write to. curl calls them on the thread that runs the
/// transfer, inside curl_multi_perform.
struct Context {
    /// The header lines of the newest answer (a redirect chain has one per hop, we see one hop).
    head: Vec<Vec<u8>>,
    head_bytes: usize,
    body: Vec<u8>,
    too_large: bool,
    /// The address of a socket that was refused, and why.
    refused: Option<(String, &'static str)>,
    own: Vec<IpAddr>,
    socket: unsafe extern "C" fn(c_int, c_int, c_int) -> c_int,
}

/// curl_write_callback for the body: size is always 1. Returning another number than was given
/// ends the transfer (CURLE_WRITE_ERROR).
unsafe extern "C" fn on_body(data: *mut c_char, size: usize, count: usize, user: *mut c_void) -> usize {
    let context = &mut *(user as *mut Context);
    let len = size.saturating_mul(count);
    if context.body.len() + len > MAX_BODY {
        context.too_large = true;
        return 0;
    }
    context.body.extend_from_slice(std::slice::from_raw_parts(data as *const u8, len));
    len
}

/// curl_write_callback for the header: one complete line per call, the status line included.
unsafe extern "C" fn on_header(data: *mut c_char, size: usize, count: usize, user: *mut c_void) -> usize {
    let context = &mut *(user as *mut Context);
    let len = size.saturating_mul(count);
    let line = std::slice::from_raw_parts(data as *const u8, len);
    if line.starts_with(b"HTTP/") {
        // A new answer begins (after "100 Continue", for example): forget the one before.
        context.head.clear();
        context.head_bytes = 0;
        context.body.clear();
        return len;
    }
    let line = line.strip_suffix(b"\n").unwrap_or(line);
    let line = line.strip_suffix(b"\r").unwrap_or(line);
    if line.is_empty() {
        return len;
    }
    context.head_bytes += line.len();
    if context.head.len() >= MAX_ANSWER_HEADERS || context.head_bytes > MAX_ANSWER_HEAD {
        context.too_large = true;
        return 0;
    }
    context.head.push(line.to_vec());
    len
}

/// curl_opensocket_callback: curl asks for every socket it needs and says where it will connect
/// it. This is where the rule "never the camera itself" holds for the real peer address,
/// whatever the URL, the DNS or a redirect said. CURL_SOCKET_BAD makes curl give up this address.
unsafe extern "C" fn on_socket(user: *mut c_void, _purpose: c_int, address: *mut CurlSockaddr) -> c_int {
    let context = &mut *(user as *mut Context);
    let a = &*address;
    match sockaddr_ip(std::ptr::addr_of!(a.addr) as *const u8, a.addrlen as usize) {
        Some(ip) => match local(ip, &context.own) {
            None => (context.socket)(a.family, a.socktype | SOCK_CLOEXEC, a.protocol),
            Some(reason) => {
                context.refused = Some((ip.to_string(), reason));
                SOCKET_BAD
            }
        },
        // Not an IP address (a Unix socket, for example).
        None => {
            context.refused = Some(("This address".into(), "not an IP address"));
            SOCKET_BAD
        }
    }
}

/// The opened libraries and the functions looked up in them. The pointers stay valid while the
/// libraries are held.
///
/// curl_easy_setopt and curl_easy_getinfo are variadic in C (`CURLcode curl_easy_setopt(CURL *,
/// CURLoption, ...)`), and are declared variadic here too, so Rust passes the third argument by
/// the C rules for variable arguments on every target. What is passed must then have exactly the
/// C type curl reads for that option: `long` (c_long) for LONG options, `curl_off_t` (i64) for
/// OFF_T options, a pointer for the rest. Callbacks are passed as pointers: on aarch64 a function
/// pointer and a data pointer are both one 64-bit value in a general register.
struct Native {
    version: unsafe extern "C" fn() -> *const c_char,
    easy_init: unsafe extern "C" fn() -> Easy,
    easy_setopt: unsafe extern "C" fn(Easy, c_int, ...) -> c_int,
    easy_getinfo: unsafe extern "C" fn(Easy, c_int, ...) -> c_int,
    easy_cleanup: unsafe extern "C" fn(Easy),
    easy_strerror: unsafe extern "C" fn(c_int) -> *const c_char,
    slist_append: unsafe extern "C" fn(Slist, *const c_char) -> Slist,
    slist_free_all: unsafe extern "C" fn(Slist),
    multi_init: unsafe extern "C" fn() -> Multi,
    multi_add_handle: unsafe extern "C" fn(Multi, Easy) -> c_int,
    multi_remove_handle: unsafe extern "C" fn(Multi, Easy) -> c_int,
    multi_perform: unsafe extern "C" fn(Multi, *mut c_int) -> c_int,
    /// (multi, extra_fds, extra_nfds, timeout_ms, ret)
    multi_poll: unsafe extern "C" fn(Multi, *mut c_void, c_uint, c_int, *mut c_int) -> c_int,
    multi_info_read: unsafe extern "C" fn(Multi, *mut c_int) -> *mut CurlMsg,
    multi_cleanup: unsafe extern "C" fn(Multi) -> c_int,
    socket: unsafe extern "C" fn(c_int, c_int, c_int) -> c_int,
    getifaddrs: unsafe extern "C" fn(*mut *mut IfAddrs) -> c_int,
    freeifaddrs: unsafe extern "C" fn(*mut IfAddrs),
    /// The file of trusted certificate authorities, when curl's own default is not there.
    ca_file: Option<CString>,
    user_agent: CString,
    _curl: libloading::Library,
    _libc: libloading::Library,
}

/// The places a Linux system keeps its bundle of trusted certificate authorities.
const CA_FILES: [&str; 3] = ["/etc/ssl/certs/ca-certificates.crt", "/etc/ssl/cert.pem", "/etc/pki/tls/certs/ca-bundle.crt"];

impl Native {
    fn open() -> Result<Native, String> {
        unsafe {
            let curl = glib::open("libcurl.so.4")?;
            let libc = glib::open("libc.so.6")?;
            let global_init: unsafe extern "C" fn(c_long) -> c_int = glib::symbol(&curl, "curl_global_init")?;
            let mut native = Native {
                version: glib::symbol(&curl, "curl_version")?,
                easy_init: glib::symbol(&curl, "curl_easy_init")?,
                easy_setopt: glib::symbol(&curl, "curl_easy_setopt")?,
                easy_getinfo: glib::symbol(&curl, "curl_easy_getinfo")?,
                easy_cleanup: glib::symbol(&curl, "curl_easy_cleanup")?,
                easy_strerror: glib::symbol(&curl, "curl_easy_strerror")?,
                slist_append: glib::symbol(&curl, "curl_slist_append")?,
                slist_free_all: glib::symbol(&curl, "curl_slist_free_all")?,
                multi_init: glib::symbol(&curl, "curl_multi_init")?,
                multi_add_handle: glib::symbol(&curl, "curl_multi_add_handle")?,
                multi_remove_handle: glib::symbol(&curl, "curl_multi_remove_handle")?,
                multi_perform: glib::symbol(&curl, "curl_multi_perform")?,
                multi_poll: glib::symbol(&curl, "curl_multi_poll")?,
                multi_info_read: glib::symbol(&curl, "curl_multi_info_read")?,
                multi_cleanup: glib::symbol(&curl, "curl_multi_cleanup")?,
                socket: glib::symbol(&libc, "socket")?,
                getifaddrs: glib::symbol(&libc, "getifaddrs")?,
                freeifaddrs: glib::symbol(&libc, "freeifaddrs")?,
                ca_file: None,
                user_agent: CString::new(format!("MicroServices/{}", env!("CARGO_PKG_VERSION"))).unwrap_or_default(),
                _curl: curl,
                _libc: libc,
            };
            let code = global_init(CURL_GLOBAL_DEFAULT);
            if code != CURLE_OK {
                return Err(format!("curl_global_init: {}", native.strerror(code)));
            }
            native.find_ca()?;
            Ok(native)
        }
    }

    unsafe fn strerror(&self, code: c_int) -> String {
        let text = (self.easy_strerror)(code);
        if text.is_null() {
            format!("curl error {code}")
        } else {
            CStr::from_ptr(text).to_string_lossy().into_owned()
        }
    }

    /// Where the trusted certificate authorities are: what this libcurl was built to use
    /// (CURLINFO_CAINFO, CURLINFO_CAPATH), or else the usual file of the system. The outcome
    /// goes to the host log.
    unsafe fn find_ca(&mut self) -> Result<(), String> {
        let easy = (self.easy_init)();
        if easy.is_null() {
            return Err("curl_easy_init failed".into());
        }
        let info = |what: c_int| {
            let mut text: *const c_char = std::ptr::null();
            let code = (self.easy_getinfo)(easy, what, &mut text as *mut *const c_char);
            (code == CURLE_OK && !text.is_null()).then(|| CStr::from_ptr(text).to_string_lossy().into_owned())
        };
        let (file, dir) = (info(CURLINFO_CAINFO), info(CURLINFO_CAPATH));
        (self.easy_cleanup)(easy);
        let version = CStr::from_ptr((self.version)()).to_string_lossy().into_owned();
        let has_default = file.as_deref().is_some_and(|f| std::path::Path::new(f).is_file()) || dir.as_deref().is_some_and(|d| std::path::Path::new(d).is_dir());
        if !has_default {
            self.ca_file = CA_FILES.iter().find(|f| std::path::Path::new(f).is_file()).and_then(|f| CString::new(*f).ok());
        }
        let proxy = ["http_proxy", "https_proxy", "all_proxy", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"].iter().filter(|n| std::env::var_os(n).is_some()).copied().collect::<Vec<_>>();
        eprintln!(
            "http: {version}; trusted authorities: file {} dir {} ({}){}; proxy variables in the environment: {} (not used)",
            file.as_deref().unwrap_or("none"),
            dir.as_deref().unwrap_or("none"),
            if has_default { "curl's default is there" } else { "curl's default is missing" },
            self.ca_file.as_ref().map(|f| format!(", using {}", f.to_string_lossy())).unwrap_or_default(),
            if proxy.is_empty() { "none".to_string() } else { proxy.join(", ") },
        );
        Ok(())
    }

    /// Every address of the device's own network interfaces, read anew for each request: an
    /// address can change while the app runs (DHCP).
    fn own_addresses(&self) -> Vec<IpAddr> {
        let mut own = Vec::new();
        unsafe {
            let mut list: *mut IfAddrs = std::ptr::null_mut();
            if (self.getifaddrs)(&mut list) != 0 {
                return own;
            }
            let mut at = list;
            while !at.is_null() {
                // The length is not given: the family says how long the address is.
                if let Some(ip) = sockaddr_ip((*at).addr, 28) {
                    own.push(ip);
                }
                at = (*at).next;
            }
            (self.freeifaddrs)(list);
        }
        own
    }

    /// One transfer without redirects: sends the hop and returns status, headers, body and
    /// the address a redirect points to.
    /// With a `sink` the body is not collected: every piece goes to the sink as it arrives.
    #[allow(clippy::too_many_arguments)]
    fn transfer(&self, hop: &Hop, to: &Target, addresses: &[IpAddr], own: &[IpAddr], insecure: bool, stop: &dyn Fn() -> bool, deadline: Instant, mut sink: Option<&mut dyn FnMut(u32, &[u8]) -> bool>) -> Result<(u32, Vec<(String, String)>, Vec<u8>, Option<String>), HttpError> {
        let internal = |what: &str| error(CONNECTION, format!("libcurl: {what}"));
        let c_string = |text: &str| CString::new(text).map_err(|_| error(BAD_ARGUMENT, "Text with a NUL character cannot be sent"));
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Err(timed_out());
        }
        let url = c_string(hop.url)?;
        let method = c_string(hop.method)?;
        let mut context = Box::new(Context { head: Vec::new(), head_bytes: 0, body: Vec::new(), too_large: false, refused: None, own: own.to_vec(), socket: self.socket });
        let mut error_text = [0 as c_char; ERROR_SIZE];
        unsafe {
            // Everything curl holds for this transfer; dropped (and so released) on every way out.
            let mut held = Held { native: self, easy: (self.easy_init)(), multi: std::ptr::null_mut(), added: false, lists: Vec::new() };
            let easy = held.easy;
            if easy.is_null() {
                return Err(internal("curl_easy_init failed"));
            }
            let check = |code: c_int, what: &str| if code == CURLE_OK { Ok(()) } else { Err(error(CONNECTION, format!("libcurl: {what}: {}", self.strerror(code)))) };
            let long = |option: c_int, value: c_long, what: &str| check((self.easy_setopt)(easy, option, value), what);
            let pointer = |option: c_int, value: *const c_void, what: &str| check((self.easy_setopt)(easy, option, value), what);
            let offset = |option: c_int, value: i64, what: &str| check((self.easy_setopt)(easy, option, value), what);

            pointer(CURLOPT_ERRORBUFFER, error_text.as_mut_ptr() as *const c_void, "error buffer")?;
            match (self.easy_setopt)(easy, CURLOPT_URL, url.as_ptr()) {
                CURLE_OK => {}
                _ => return Err(error(BAD_ARGUMENT, "The URL is not valid")),
            }
            pointer(CURLOPT_PROTOCOLS_STR, c"http,https".as_ptr().cast(), "protocols")?;
            long(CURLOPT_FOLLOWLOCATION, 0, "redirects")?;
            // No proxy, whatever the environment says: the checks below are made for direct connections.
            pointer(CURLOPT_PROXY, c"".as_ptr().cast(), "proxy")?;
            pointer(CURLOPT_NOPROXY, c"*".as_ptr().cast(), "proxy")?;
            long(CURLOPT_NOSIGNAL, 1, "signals")?;
            // Not on every libcurl; without it a cleanup may wait for a name lookup of curl's own,
            // which does not happen here (names are resolved before).
            let _ = (self.easy_setopt)(easy, CURLOPT_QUICK_EXIT, 1 as c_long);
            pointer(CURLOPT_USERAGENT, self.user_agent.as_ptr().cast(), "user agent")?;
            // A streamed answer (the agent tunnel) may take much longer than a script's request.
            let longest = if sink.is_some() { MAX_STREAM_MS } else { MAX_TIMEOUT_MS };
            long(CURLOPT_TIMEOUT_MS, left.as_millis().clamp(1, longest as u128) as c_long, "timeout")?;
            offset(CURLOPT_MAXFILESIZE_LARGE, MAX_BODY as i64, "size limit")?;
            long(CURLOPT_SSL_VERIFYPEER, if insecure { 0 } else { 1 }, "certificate check")?;
            long(CURLOPT_SSL_VERIFYHOST, if insecure { 0 } else { 2 }, "certificate check")?;
            if let Some(file) = &self.ca_file {
                pointer(CURLOPT_CAINFO, file.as_ptr().cast(), "certificate authorities")?;
            }

            let user = &mut *context as *mut Context as *const c_void;
            pointer(CURLOPT_WRITEFUNCTION, on_body as *const c_void, "body callback")?;
            pointer(CURLOPT_WRITEDATA, user, "body callback")?;
            pointer(CURLOPT_HEADERFUNCTION, on_header as *const c_void, "header callback")?;
            pointer(CURLOPT_HEADERDATA, user, "header callback")?;
            pointer(CURLOPT_OPENSOCKETFUNCTION, on_socket as *const c_void, "socket callback")?;
            pointer(CURLOPT_OPENSOCKETDATA, user, "socket callback")?;

            // The name is already resolved: curl gets the allowed addresses and looks nothing up.
            if to.host.parse::<IpAddr>().is_err() {
                let list = addresses.iter().map(|ip| if ip.is_ipv6() { format!("[{ip}]") } else { ip.to_string() }).collect::<Vec<_>>().join(",");
                let entry = c_string(&format!("{}:{}:{list}", to.host, to.port))?;
                let resolve = held.list(&[entry]).ok_or_else(|| internal("out of memory"))?;
                pointer(CURLOPT_RESOLVE, resolve, "addresses")?;
            }

            // "Expect:" switches off the wait for "100 Continue" before a large body.
            let mut lines = vec![c"Expect:".to_owned()];
            for (name, value) in hop.headers {
                // "Name;" is curl's way to send a header with an empty value.
                lines.push(c_string(&if value.is_empty() { format!("{name};") } else { format!("{name}: {value}") })?);
            }
            let headers = held.list(&lines).ok_or_else(|| internal("out of memory"))?;
            pointer(CURLOPT_HTTPHEADER, headers, "headers")?;

            match (hop.method, hop.body) {
                (_, Some(body)) => {
                    // The body is not copied by curl: `hop.body` outlives the transfer.
                    offset(CURLOPT_POSTFIELDSIZE_LARGE, body.len() as i64, "body")?;
                    pointer(CURLOPT_POSTFIELDS, if body.is_empty() { c"".as_ptr().cast() } else { body.as_ptr().cast() }, "body")?;
                    if hop.method != "POST" {
                        pointer(CURLOPT_CUSTOMREQUEST, method.as_ptr().cast(), "method")?;
                    }
                }
                ("GET", None) => {}
                ("HEAD", None) => long(CURLOPT_NOBODY, 1, "method")?,
                ("POST", None) => {
                    long(CURLOPT_POST, 1, "method")?;
                    offset(CURLOPT_POSTFIELDSIZE_LARGE, 0, "body")?;
                    pointer(CURLOPT_POSTFIELDS, c"".as_ptr().cast(), "body")?;
                }
                (_, None) => pointer(CURLOPT_CUSTOMREQUEST, method.as_ptr().cast(), "method")?,
            }

            held.multi = (self.multi_init)();
            if held.multi.is_null() {
                return Err(internal("curl_multi_init failed"));
            }
            if (self.multi_add_handle)(held.multi, easy) != 0 {
                return Err(internal("curl_multi_add_handle failed"));
            }
            held.added = true;
            // The transfer, in steps: curl works, then waits for the sockets at most STEP.
            loop {
                let mut running: c_int = 0;
                if (self.multi_perform)(held.multi, &mut running) != 0 {
                    return Err(internal("curl_multi_perform failed"));
                }
                // A streamed body is handed on after every step, so nothing piles up here.
                if let Some(sink) = sink.as_mut() {
                    if !context.body.is_empty() {
                        let mut status: c_long = 0;
                        let _ = (self.easy_getinfo)(easy, CURLINFO_RESPONSE_CODE, &mut status as *mut c_long);
                        let piece = std::mem::take(&mut context.body);
                        if !(*sink)(status as u32, &piece) {
                            return Err(stopped());
                        }
                    }
                }
                if running == 0 {
                    break;
                }
                if stop() {
                    return Err(stopped());
                }
                if Instant::now() >= deadline {
                    return Err(timed_out());
                }
                let mut ready: c_int = 0;
                if (self.multi_poll)(held.multi, std::ptr::null_mut(), 0, STEP.as_millis() as c_int, &mut ready) != 0 {
                    return Err(internal("curl_multi_poll failed"));
                }
            }
            let mut result = None;
            loop {
                let mut queued: c_int = 0;
                let message = (self.multi_info_read)(held.multi, &mut queued);
                if message.is_null() {
                    break;
                }
                if (*message).msg == CURLMSG_DONE {
                    result = Some((*message).data.result);
                }
            }
            let code = result.ok_or_else(|| internal("the transfer ended without a result"))?;
            if code != CURLE_OK {
                let detail = CStr::from_ptr(error_text.as_ptr()).to_string_lossy().into_owned();
                let detail = if detail.is_empty() { self.strerror(code) } else { detail };
                return Err(failure(code, &detail, &context, to));
            }
            let mut status: c_long = 0;
            check((self.easy_getinfo)(easy, CURLINFO_RESPONSE_CODE, &mut status as *mut c_long), "status")?;
            if status == 0 {
                return Err(error(BAD_ANSWER, "The answer is not valid HTTP: no status"));
            }
            // The string belongs to the handle: copied before the handle goes.
            let mut redirect: *const c_char = std::ptr::null();
            let _ = (self.easy_getinfo)(easy, CURLINFO_REDIRECT_URL, &mut redirect as *mut *const c_char);
            let redirect = (!redirect.is_null()).then(|| CStr::from_ptr(redirect).to_string_lossy().into_owned());
            drop(held);
            Ok((status as u32, answer_headers(&context.head), std::mem::take(&mut context.body), redirect))
        }
    }
}

/// A failed transfer as the error a script gets.
fn failure(code: c_int, detail: &str, context: &Context, to: &Target) -> HttpError {
    let host = &to.host;
    if let Some((address, reason)) = &context.refused {
        return blocked(&format!("{host} ({address})"), reason);
    }
    if context.too_large {
        return error(TOO_LARGE, format!("The answer is larger than {} MB, or its headers are larger than {} KB", MAX_BODY / (1024 * 1024), MAX_ANSWER_HEAD / 1024));
    }
    match code {
        CURLE_URL_MALFORMAT | CURLE_UNSUPPORTED_PROTOCOL => error(BAD_ARGUMENT, format!("The URL is not valid: {detail}")),
        CURLE_COULDNT_RESOLVE_HOST => error(DNS, format!("The host name {host} was not found: {detail}")),
        CURLE_OPERATION_TIMEDOUT => error(TIMEOUT, format!("No answer from {host} in time: {detail}")),
        CURLE_FILESIZE_EXCEEDED => error(TOO_LARGE, format!("The answer is larger than {} MB", MAX_BODY / (1024 * 1024))),
        CURLE_PEER_FAILED_VERIFICATION | CURLE_SSL_CACERT_BADFILE | CURLE_SSL_ISSUER_ERROR => error(
            TLS,
            format!("The certificate of {host} is not trusted by the camera: {detail}. A server with a self-signed certificate can be called with `insecure: true` in http.request, which switches the check off for that call."),
        ),
        CURLE_SSL_CONNECT_ERROR | CURLE_SSL_CERTPROBLEM | CURLE_SSL_CIPHER | CURLE_SSL_PINNEDPUBKEYNOTMATCH | CURLE_SSL_INVALIDCERTSTATUS => error(TLS, format!("No secure connection to {host}: {detail}")),
        CURLE_COULDNT_CONNECT | CURLE_GOT_NOTHING | CURLE_SEND_ERROR | CURLE_RECV_ERROR | CURLE_PARTIAL_FILE | CURLE_HTTP2 | CURLE_HTTP2_STREAM => error(CONNECTION, format!("No connection to {host}, or it broke: {detail}")),
        CURLE_WEIRD_SERVER_REPLY | CURLE_BAD_CONTENT_ENCODING | CURLE_WRITE_ERROR => error(BAD_ANSWER, format!("The answer of {host} is not valid HTTP: {detail}")),
        _ => error(CONNECTION, format!("The request to {host} failed: {detail} (curl error {code})")),
    }
}

/// The curl handles and lists of one transfer. Dropping releases them in the order curl asks for.
struct Held<'a> {
    native: &'a Native,
    easy: Easy,
    multi: Multi,
    added: bool,
    lists: Vec<Slist>,
}

impl Held<'_> {
    /// Makes a curl_slist of the lines (curl copies them); it is freed with the rest.
    unsafe fn list(&mut self, lines: &[CString]) -> Option<*const c_void> {
        let mut list: Slist = std::ptr::null_mut();
        for line in lines {
            let longer = (self.native.slist_append)(list, line.as_ptr());
            if longer.is_null() {
                (self.native.slist_free_all)(list);
                return None;
            }
            list = longer;
        }
        self.lists.push(list);
        Some(list as *const c_void)
    }
}

impl Drop for Held<'_> {
    fn drop(&mut self) {
        unsafe {
            if self.added {
                (self.native.multi_remove_handle)(self.multi, self.easy);
            }
            if !self.easy.is_null() {
                (self.native.easy_cleanup)(self.easy);
            }
            if !self.multi.is_null() {
                (self.native.multi_cleanup)(self.multi);
            }
            for list in self.lists.drain(..) {
                (self.native.slist_free_all)(list);
            }
        }
    }
}

impl Http for Native {
    fn stream(&self, request: &Request, stop: &dyn Fn() -> bool, sink: &mut dyn FnMut(u32, &[u8]) -> bool) -> Result<u32, HttpError> {
        let deadline = Instant::now() + request.timeout;
        let own = self.own_addresses();
        let to = target(&request.url)?;
        check_host(&to, &own)?;
        let addresses = resolve(&to, &own, stop, deadline)?;
        let hop = Hop { url: &request.url, method: &request.method, headers: &request.headers, body: request.body.as_deref() };
        let (status, _, _, _) = self.transfer(&hop, &to, &addresses, &own, request.insecure, stop, deadline, Some(sink))?;
        Ok(status)
    }

    fn request(&self, request: &Request, stop: &dyn Fn() -> bool) -> Result<Response, HttpError> {
        let deadline = Instant::now() + request.timeout;
        let own = self.own_addresses();
        let (mut url, mut method, mut headers) = (request.url.clone(), request.method.clone(), request.headers.clone());
        let mut has_body = request.body.is_some();
        let mut to = target(&url)?;
        for hop in 0..=MAX_REDIRECTS {
            if stop() {
                return Err(stopped());
            }
            // Every hop passes the same checks: the text of its URL, its addresses, its sockets.
            check_host(&to, &own)?;
            let addresses = resolve(&to, &own, stop, deadline)?;
            let body = request.body.as_deref().filter(|_| has_body);
            let (status, answer, content, location) = self.transfer(&Hop { url: &url, method: &method, headers: &headers, body }, &to, &addresses, &own, request.insecure, stop, deadline, None)?;
            match next_hop(status, location, &to, &mut method, &mut headers, &mut has_body)? {
                None => return Ok(Response { status, url, headers: answer, body: content }),
                Some(_) if hop == MAX_REDIRECTS => break,
                Some((next, target)) => (url, to) = (next, target),
            }
        }
        Err(error(REDIRECT, format!("More than {MAX_REDIRECTS} redirects")))
    }
}

// ---- Canned answers, for work on a PC (`--dev`) ----

/// Every URL answers 200 with a small JSON echo of the request; a path that ends in
/// "/status/<number>" answers with that status. The same checks apply as on the camera, except
/// that host names are not looked up.
struct Fake;

impl Http for Fake {
    /// A short answer in the form of an OpenAI-compatible stream, so the agent panel can be worked on at a PC.
    fn stream(&self, request: &Request, _stop: &dyn Fn() -> bool, sink: &mut dyn FnMut(u32, &[u8]) -> bool) -> Result<u32, HttpError> {
        check_host(&target(&request.url)?, &[])?;
        for word in ["This ", "is ", "the ", "stand-in ", "of ", "the ", "host ", "on ", "a ", "PC: ", "no ", "provider ", "was ", "asked."] {
            std::thread::sleep(Duration::from_millis(60));
            if !sink(200, format!("data: {{\"choices\":[{{\"delta\":{{\"content\":{}}}}}]}}\n\n", json(word)).as_bytes()) {
                return Err(stopped());
            }
        }
        sink(200, b"data: [DONE]\n\n");
        Ok(200)
    }

    fn request(&self, request: &Request, _stop: &dyn Fn() -> bool) -> Result<Response, HttpError> {
        check_host(&target(&request.url)?, &[])?;
        let path = request.url.split(['?', '#']).next().unwrap_or("");
        let status = path.rsplit_once("/status/").and_then(|(_, n)| n.parse::<u32>().ok()).filter(|n| (200..600).contains(n)).unwrap_or(200);
        let headers = request.headers.iter().map(|(name, value)| format!("{}:{}", json(&name.to_ascii_lowercase()), json(value))).collect::<Vec<_>>().join(",");
        let body = request.body.as_deref().map(|b| json(&String::from_utf8_lossy(b))).unwrap_or_else(|| "null".into());
        let echo = format!(
            "{{\"standIn\":true,\"method\":{},\"url\":{},\"headers\":{{{headers}}},\"body\":{body},\"bodyBytes\":{}}}",
            json(&request.method),
            json(&request.url),
            request.body.as_ref().map_or(0, Vec::len)
        );
        let body = if request.method == "HEAD" { Vec::new() } else { echo.into_bytes() };
        Ok(Response { status, url: request.url.clone(), headers: vec![("content-type".into(), "application/json".into()), ("content-length".into(), body.len().to_string())], body })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn md5_of_known_texts() {
        assert_eq!(hex(&md5(b"")), "d41d8cd98f00b204e9800998ecf8427e");
        assert_eq!(hex(&md5(b"abc")), "900150983cd24fb0d6963f7d28e17f72");
        assert_eq!(hex(&md5(&[b'a'; 1000])), "cabe45dcc9ae5b66ba86600cca6b8ba8");
    }

    #[test]
    fn digest_of_the_rfcs() {
        let login = Login { user: "Mufasa".into(), password: "Circle Of Life".into(), kind: Kind::Auto };
        // RFC 2617, section 3.5.
        let Some(Scheme::Digest(challenge, _)) = choose("Digest realm=\"testrealm@host.com\", qop=\"auth,auth-int\", nonce=\"dcd98b7102dd2f0e8b11d0f600bfb0c093\", opaque=\"5ccc069c403ebaf9f0171e9517f40e41\"", Kind::Auto) else { panic!("no digest") };
        let value = digest(&login, &challenge, "GET", "/dir/index.html", 1, "0a4f113b");
        assert!(value.contains("response=\"6629fae49393a05397450978507c4ef1\""), "{value}");
        assert!(value.contains("nc=00000001") && value.contains("opaque=\"5ccc069c403ebaf9f0171e9517f40e41\"") && !value.contains("algorithm"), "{value}");
        // RFC 7616, section 3.9.1: two challenges in one value, SHA-256 wins.
        let login = Login { user: "Mufasa".into(), password: "Circle of Life".into(), kind: Kind::Digest };
        let offered = "Digest realm=\"http-auth@example.org\", qop=\"auth, auth-int\", algorithm=MD5, nonce=\"7ypf/xlj9XXwfDPEoM4URrv/xwf94BcCAzFZH4GiTo0v\", opaque=\"FQhe/qaU925kfnzjCev0ciny7QMkPqMAFRtzCUYo5tdS\", Digest realm=\"http-auth@example.org\", qop=\"auth, auth-int\", algorithm=SHA-256, nonce=\"7ypf/xlj9XXwfDPEoM4URrv/xwf94BcCAzFZH4GiTo0v\", opaque=\"FQhe/qaU925kfnzjCev0ciny7QMkPqMAFRtzCUYo5tdS\"";
        let Some(Scheme::Digest(challenge, _)) = choose(offered, Kind::Digest) else { panic!("no digest") };
        assert!(challenge.sha256);
        let value = digest(&login, &challenge, "GET", "/dir/index.html", 1, "f2/wE4q74E6zIJEtWaHKaf5wv/H5QzzpXusqGemxURZJ");
        assert!(value.contains("response=\"753927fa0e85d155564e2e272a28d1802ca10daf4496794697cf8db5856cb6c1\""), "{value}");
    }

    #[test]
    fn which_login_is_chosen() {
        assert!(matches!(choose("Basic realm=\"x\"", Kind::Auto), Some(Scheme::Basic)));
        assert!(choose("Basic realm=\"x\"", Kind::Digest).is_none());
        assert!(matches!(choose("Basic realm=\"x\", Digest realm=\"a, b\", nonce=\"n\", stale=TRUE", Kind::Auto), Some(Scheme::Digest(c, 0)) if c.stale && c.realm == "a, b" && !c.qop));
        assert!(choose("Digest realm=\"x\", nonce=\"n\", qop=\"auth-int\"", Kind::Auto).is_none());
        assert!(choose("Digest realm=\"x\", nonce=\"n\", algorithm=SHA-512-256", Kind::Auto).is_none());
        assert!(choose("Negotiate abc==", Kind::Auto).is_none());
        assert_eq!(request_uri("http://host:8080"), "/");
        assert_eq!(request_uri("https://u:p@host/a/b?c=d#e"), "/a/b?c=d");
        assert_eq!(request_uri("http://host?x=1"), "/");
        assert_eq!(base64(b"Aladdin:open sesame"), "QWxhZGRpbjpvcGVuIHNlc2FtZQ==");
    }
}

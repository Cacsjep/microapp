//! The kv package, native side: a small store of named values that stays between runs, one store
//! for all scripts. There is no native library, so the package is always available.
//!
//! The store is one JSON file in the app's data folder, beside the folder of the user's files
//! (localdata/kv.json on the camera, which survives updates of the app): an object with one
//! member per key. It is read once at start and kept in memory; every change writes the whole
//! file beside the old one and moves it over, so a power cut leaves the old or the new store.
//! The limits keep the file small, to spare the camera's flash memory.
//!
//! The values are JSON text made by the script side (JSON.stringify) and are stored as they
//! come: this module only checks that a value is one self-contained piece of JSON, so no value
//! can damage the file around it.

use crate::bindings::host::kv::store as wit;
use crate::http::json;
use crate::run::State;
use std::collections::BTreeMap;
use std::io::Write as _;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};

/// Longest key, in bytes of UTF-8.
const MAX_KEY: usize = 128;
/// Largest value, as JSON text.
const MAX_VALUE: usize = 64 * 1024;
const MAX_KEYS: usize = 1000;
/// Largest store: the size of the file.
const MAX_STORE: usize = 256 * 1024;

const BAD_KEY: u32 = 1;
const VALUE_TOO_LARGE: u32 = 2;
const TOO_MANY_KEYS: u32 = 3;
const STORE_FULL: u32 = 4;
const NOT_SAVED: u32 = 5;
const NOT_JSON: u32 = 6;

fn fail<T>(code: u32, message: impl Into<String>) -> Result<T, wit::Error> {
    Err(wit::Error { code, message: message.into() })
}

pub struct Store {
    file: PathBuf,
    /// Every key with its value as JSON text. Held for a whole change, the write of the file
    /// included, so the file always follows the memory.
    values: Mutex<BTreeMap<String, String>>,
}

/// What a run holds of this package.
pub type Handle = Arc<Store>;

/// Opens the store, reading its file once. A missing file is an empty store. A file that cannot
/// be understood is moved aside (kv.json.bad) and the store starts empty, so the package always
/// works.
pub fn open(file: &str) -> Result<Handle, String> {
    let file = PathBuf::from(file);
    let values = match std::fs::read_to_string(&file) {
        Ok(text) => parse(&text).unwrap_or_else(|| {
            let mut name = file.file_name().unwrap_or_default().to_os_string();
            name.push(".bad");
            let aside = file.with_file_name(name);
            eprintln!("kv: {} is not a store, moved to {}", file.display(), aside.display());
            let _ = std::fs::rename(&file, &aside);
            BTreeMap::new()
        }),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => BTreeMap::new(),
        Err(e) => {
            // Put aside like a broken store, so the next save does not replace what is there.
            let mut name = file.file_name().unwrap_or_default().to_os_string();
            name.push(".bad");
            let aside = file.with_file_name(name);
            eprintln!("kv: cannot read {}: {e}; moved to {}", file.display(), aside.display());
            let _ = std::fs::rename(&file, &aside);
            BTreeMap::new()
        }
    };
    Ok(Arc::new(Store { file, values: Mutex::new(values) }))
}

impl Store {
    /// A lock that a panic elsewhere cannot make unusable.
    fn lock(&self) -> MutexGuard<'_, BTreeMap<String, String>> {
        self.values.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Writes the file: beside the old one first, then moved over it.
    fn save(&self, text: &str) -> std::io::Result<()> {
        if let Some(parent) = self.file.parent().filter(|p| !p.as_os_str().is_empty()) {
            std::fs::create_dir_all(parent)?;
        }
        let mut name = self.file.file_name().unwrap_or_default().to_os_string();
        name.push(".part~");
        let temp = self.file.with_file_name(name);
        let written = std::fs::File::create(&temp).and_then(|mut f| {
            f.write_all(text.as_bytes())?;
            f.sync_all()
        });
        written.and_then(|_| std::fs::rename(&temp, &self.file)).inspect_err(|_| {
            let _ = std::fs::remove_file(&temp);
        })
    }
}

/// The store as the text of its file: one member per line.
fn text(values: &BTreeMap<String, String>) -> String {
    let mut out = String::from("{\n");
    for (i, (key, value)) in values.iter().enumerate() {
        if i > 0 {
            out.push_str(",\n");
        }
        out.push_str(&json(key));
        out.push(':');
        out.push_str(value);
    }
    out.push_str("\n}\n");
    out
}

fn check_key(key: &str) -> Result<(), wit::Error> {
    if key.is_empty() {
        return fail(BAD_KEY, "The key is empty");
    }
    if key.len() > MAX_KEY {
        return fail(BAD_KEY, format!("The key is longer than {MAX_KEY} bytes"));
    }
    Ok(())
}

fn handle(state: &State) -> Result<&Store, wit::Error> {
    state.packages.kv.as_deref().ok_or_else(|| wit::Error { code: 0, message: "kv is not available on this device".into() })
}

impl wit::Host for State {
    fn get(&mut self, key: String) -> Result<Option<String>, wit::Error> {
        let store = handle(self)?;
        check_key(&key)?;
        let value = store.lock().get(&key).cloned();
        Ok(value)
    }

    fn set(&mut self, key: String, value: String) -> Result<(), wit::Error> {
        let store = handle(self)?;
        check_key(&key)?;
        if value.len() > MAX_VALUE {
            return fail(VALUE_TOO_LARGE, format!("The value is larger than {} KB as JSON text", MAX_VALUE / 1024));
        }
        if !Scan::new(&value).whole_value() {
            return fail(NOT_JSON, "The value is not valid JSON");
        }
        let mut values = store.lock();
        // The value that is there already: nothing to write, the flash is spared.
        if values.get(&key) == Some(&value) {
            return Ok(());
        }
        if !values.contains_key(&key) && values.len() >= MAX_KEYS {
            return fail(TOO_MANY_KEYS, format!("The store is full: {MAX_KEYS} keys at most"));
        }
        let old = values.insert(key.clone(), value);
        let file = text(&values);
        let result = if file.len() > MAX_STORE {
            fail(STORE_FULL, format!("The store is full: {} KB at most for all keys and values", MAX_STORE / 1024))
        } else {
            store.save(&file).or_else(|e| {
                eprintln!("kv: cannot save {}: {e}", store.file.display());
                fail(NOT_SAVED, format!("The store could not be saved: {e}"))
            })
        };
        // Not stored: the memory goes back to what the file holds.
        if result.is_err() {
            match old {
                Some(old) => values.insert(key, old),
                None => values.remove(&key),
            };
        }
        result
    }

    fn remove(&mut self, key: String) -> Result<(), wit::Error> {
        let store = handle(self)?;
        check_key(&key)?;
        let mut values = store.lock();
        let Some(old) = values.remove(&key) else { return Ok(()) };
        store.save(&text(&values)).or_else(|e| {
            eprintln!("kv: cannot save {}: {e}", store.file.display());
            values.insert(key, old);
            fail(NOT_SAVED, format!("The store could not be saved: {e}"))
        })
    }

    fn keys(&mut self) -> Result<Vec<String>, wit::Error> {
        Ok(handle(self)?.lock().keys().cloned().collect())
    }
}

// ---- Reading the file ----

/// The members of the file's object, each value as its JSON text. `None` when the text is not
/// such an object.
pub(crate) fn parse(text: &str) -> Option<BTreeMap<String, String>> {
    let mut scan = Scan::new(text);
    let mut values = BTreeMap::new();
    scan.space();
    scan.byte(b'{')?;
    scan.space();
    if scan.peek() != Some(b'}') {
        loop {
            scan.space();
            let key = scan.string()?;
            scan.space();
            scan.byte(b':')?;
            scan.space();
            let from = scan.at;
            scan.value()?;
            values.insert(key, text[from..scan.at].to_string());
            scan.space();
            match scan.next()? {
                b',' => {}
                b'}' => break,
                _ => return None,
            }
        }
    } else {
        scan.at += 1;
    }
    scan.space();
    (scan.at == text.len()).then_some(values)
}

/// The text of a JSON string value (`"a\\nb"` with its quotes), escapes resolved. `None` when the
/// value is not a string.
pub(crate) fn string(value: &str) -> Option<String> {
    let value = value.trim();
    let mut scan = Scan::new(value);
    let text = scan.string()?;
    (scan.at == value.len()).then_some(text)
}

/// Walks over JSON text. It finds where a value ends and refuses text that is not one
/// self-contained value; it does not check every rule of JSON inside it (the values are made by
/// JSON.stringify).
struct Scan<'a> {
    text: &'a [u8],
    at: usize,
}

impl<'a> Scan<'a> {
    fn new(text: &'a str) -> Scan<'a> {
        Scan { text: text.as_bytes(), at: 0 }
    }

    fn peek(&self) -> Option<u8> {
        self.text.get(self.at).copied()
    }

    fn next(&mut self) -> Option<u8> {
        let b = self.peek()?;
        self.at += 1;
        Some(b)
    }

    fn byte(&mut self, wanted: u8) -> Option<()> {
        (self.next()? == wanted).then_some(())
    }

    fn space(&mut self) {
        while matches!(self.peek(), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            self.at += 1;
        }
    }

    /// A string, with its escapes resolved.
    fn string(&mut self) -> Option<String> {
        self.byte(b'"')?;
        let mut out = Vec::new();
        loop {
            match self.next()? {
                b'"' => break,
                b'\\' => {
                    let c = match self.next()? {
                        b'"' => '"',
                        b'\\' => '\\',
                        b'/' => '/',
                        b'b' => '\u{8}',
                        b'f' => '\u{c}',
                        b'n' => '\n',
                        b'r' => '\r',
                        b't' => '\t',
                        b'u' => {
                            let hex = std::str::from_utf8(self.text.get(self.at..self.at + 4)?).ok()?;
                            self.at += 4;
                            char::from_u32(u32::from_str_radix(hex, 16).ok()?)?
                        }
                        _ => return None,
                    };
                    out.extend_from_slice(c.encode_utf8(&mut [0; 4]).as_bytes());
                }
                b if b < 0x20 => return None,
                b => out.push(b),
            }
        }
        String::from_utf8(out).ok()
    }

    /// Moves over one value: a string, an object or array with balanced brackets, or a plain
    /// word (a number, true, false, null).
    fn value(&mut self) -> Option<()> {
        // The open brackets, innermost last.
        let mut open: Vec<u8> = Vec::new();
        loop {
            match self.next()? {
                b'"' => {
                    loop {
                        match self.next()? {
                            b'"' => break,
                            b'\\' => {
                                self.next()?;
                            }
                            b if b < 0x20 => return None,
                            _ => {}
                        }
                    }
                }
                b'{' => open.push(b'}'),
                b'[' => open.push(b']'),
                b @ (b'}' | b']') => {
                    if open.pop() != Some(b) {
                        return None;
                    }
                }
                // Between values, inside brackets only.
                b',' | b':' | b' ' | b'\t' | b'\n' | b'\r' if !open.is_empty() => continue,
                b if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'+' | b'.') => {
                    while self.peek().is_some_and(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'+' | b'.')) {
                        self.at += 1;
                    }
                }
                _ => return None,
            }
            if open.is_empty() {
                return Some(());
            }
        }
    }

    /// True when the text is exactly one value.
    fn whole_value(mut self) -> bool {
        self.value().is_some() && self.at == self.text.len()
    }
}

//! The files package, native side: a script reads, writes and lists the user's own files, the
//! ones in the editor's file panel. There is no native library: the package works on the same
//! `Files` object as the editor's API (crate::files), which checks every path and limit.
//!
//! The rule for scripts is kept here, in the host: a script may read and list everything, but
//! write, append and remove only inside the folder "data", so it cannot overwrite its own source
//! or other scripts. The shipped libraries ("std") are not part of the user's files; `Files`
//! refuses that folder.

use crate::bindings::host::files::user_files as wit;
use crate::files::{Failure, Files, MAX_FILE};
use crate::run::State;
use std::sync::Arc;

/// The only folder a script may change. Paths are checked by `Files` (plain names, no ".."), so
/// a path that starts with this stays inside the folder.
const WRITABLE: &str = "data/";

const BAD_PATH: u32 = 1;
const NOT_FOUND: u32 = 2;
const LIMIT: u32 = 3;
const READ_ONLY: u32 = 4;
const FILE_ERROR: u32 = 5;

/// What a run holds of this package: the user's files, shared with the editor's API.
pub type Handle = Arc<Files>;

/// Opens the package. It needs no library, so it is always available.
pub fn open(files: Arc<Files>) -> Result<Handle, String> {
    Ok(files)
}

fn handle(state: &State) -> Result<&Files, wit::Error> {
    state.packages.files.as_deref().ok_or_else(|| wit::Error { code: 0, message: "files is not available on this device".into() })
}

/// The status of the editor's API as this package's error code.
fn failure(Failure(status, message): Failure) -> wit::Error {
    let code = match status {
        400 => BAD_PATH,
        404 => NOT_FOUND,
        413 => LIMIT,
        _ => FILE_ERROR,
    };
    wit::Error { code, message }
}

/// The files of a call that changes `path`: only inside "data".
fn writable<'a>(state: &'a State, path: &str) -> Result<&'a Files, wit::Error> {
    let files = handle(state)?;
    if !path.starts_with(WRITABLE) {
        return Err(wit::Error { code: READ_ONLY, message: "A script can only change files in the folder data, for example \"data/notes.txt\"".into() });
    }
    Ok(files)
}

fn read(state: &State, path: &str) -> Result<Vec<u8>, wit::Error> {
    let bytes = handle(state)?.read(path).map_err(failure)?;
    // Nothing larger can be saved through the host; a file put there some other way is refused.
    if bytes.len() > MAX_FILE {
        return Err(wit::Error { code: LIMIT, message: "The file is too large: 4 MB at most".into() });
    }
    Ok(bytes)
}

impl wit::Host for State {
    fn read(&mut self, path: String) -> Result<String, wit::Error> {
        let bytes = read(self, &path)?;
        // Text only: bytes that are not UTF-8 become the replacement character.
        Ok(String::from_utf8(bytes).unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned()))
    }
    fn write(&mut self, path: String, text: String) -> Result<(), wit::Error> {
        writable(self, &path)?.write(&path, text.as_bytes()).map_err(failure)
    }
    fn append(&mut self, path: String, text: String) -> Result<(), wit::Error> {
        writable(self, &path)?.append(&path, text.as_bytes()).map_err(failure)
    }
    fn list(&mut self, folder: String) -> Result<Vec<wit::Entry>, wit::Error> {
        let list = handle(self)?.list_in(&folder).map_err(failure)?;
        Ok(list.into_iter().map(|e| wit::Entry { path: e.path, size: e.size as f64, modified: e.modified as f64 }).collect())
    }
    fn remove(&mut self, path: String) -> Result<(), wit::Error> {
        writable(self, &path)?.delete_file(&path).map_err(failure)
    }
    fn read_bytes(&mut self, path: String) -> Result<Vec<u8>, wit::Error> {
        read(self, &path)
    }
    fn write_bytes(&mut self, path: String, bytes: Vec<u8>) -> Result<(), wit::Error> {
        writable(self, &path)?.write(&path, &bytes).map_err(failure)
    }
}

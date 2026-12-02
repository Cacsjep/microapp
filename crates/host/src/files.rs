//! The user's files on the camera: scripts and whatever else is uploaded, kept in the app's own
//! data folder (localdata/files). The editor lists, reads, writes, renames and deletes them through
//! the host API, and a run gets every script file so that imports between files work.
//!
//! Paths come from the browser, so every path is checked here: plain names with "/" between
//! folders, nothing that could leave the folder.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

/// Largest single file. A request body is limited to the same size (http::MAX_BODY).
pub const MAX_FILE: usize = 4 * 1024 * 1024;
/// All files together.
pub const MAX_TOTAL: u64 = 64 * 1024 * 1024;
pub const MAX_FILES: usize = 500;
const MAX_DEPTH: usize = 6;

/// The folder name of the shipped libraries ("std/vapix"). No file of the user may live there.
pub const STD: &str = "std";

/// The file a new installation starts with.
pub const STARTER_NAME: &str = "main.js";
pub const STARTER: &str = "const [model, err] = param.get(\"root.Brand.ProdShortName\");\nif (err) {\n  log.error(err.message);\n} else {\n  log.info(\"This camera is a \" + model);\n}\n";

pub struct Entry {
    pub path: String,
    pub size: u64,
    /// Milliseconds since 1970.
    pub modified: u128,
}

/// What went wrong, as the status and sentence the API answers.
pub struct Failure(pub u16, pub String);

fn bad(text: &str) -> Failure {
    Failure(400, text.into())
}

fn io(what: &str, e: std::io::Error) -> Failure {
    if e.kind() == std::io::ErrorKind::NotFound {
        return Failure(404, "The file does not exist".into());
    }
    eprintln!("files: {what}: {e}");
    Failure(500, format!("Could not {what}: {e}"))
}

pub struct Files {
    root: PathBuf,
    /// Held while a file is written, moved or deleted: every request has its own thread.
    changing: Mutex<()>,
}

impl Files {
    /// Opens the folder, creating it with the starter script on first use.
    pub fn open(root: &str) -> Files {
        let files = Files { root: PathBuf::from(root), changing: Mutex::new(()) };
        if !files.root.exists() {
            if let Err(e) = fs::create_dir_all(&files.root).and_then(|_| fs::write(files.root.join(STARTER_NAME), STARTER)) {
                eprintln!("files: cannot create {root}: {e}");
            }
        }
        files
    }

    /// Checks a path from the browser and turns it into a place inside the folder.
    fn place(&self, path: &str) -> Result<PathBuf, Failure> {
        let parts: Vec<&str> = path.split('/').collect();
        if path.is_empty() || path.len() > 200 || parts.len() > MAX_DEPTH {
            return Err(bad("The path is empty, too long or too deep"));
        }
        if parts[0] == STD {
            return Err(bad("The folder std is taken by the shipped libraries"));
        }
        let mut place = self.root.clone();
        for part in parts {
            let plain = !part.is_empty()
                && part.len() <= 80
                && !part.starts_with('.')
                && !part.ends_with('.')
                && !part.ends_with(' ')
                && part.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | ' ' | '(' | ')'));
            if !plain {
                return Err(bad("A name may hold letters, digits, spaces and . _ - ( ) and must not start or end with a dot"));
            }
            place.push(part);
        }
        Ok(place)
    }

    /// Checks a path against the naming rules without touching the file.
    pub fn check(&self, path: &str) -> Result<(), Failure> {
        self.place(path).map(|_| ())
    }

    pub fn list(&self) -> Vec<Entry> {
        let mut entries = Vec::new();
        walk(&self.root, &self.root, &mut entries);
        entries.sort_by(|a, b| a.path.cmp(&b.path));
        entries
    }

    pub fn read(&self, path: &str) -> Result<Vec<u8>, Failure> {
        let place = self.place(path)?;
        if place.is_dir() {
            return Err(Failure(404, "The file does not exist".into()));
        }
        fs::read(place).map_err(|e| io("read the file", e))
    }

    pub fn write(&self, path: &str, bytes: &[u8]) -> Result<(), Failure> {
        let place = self.place(path)?;
        let _one = self.changing.lock().unwrap();
        if bytes.len() > MAX_FILE {
            return Err(Failure(413, "The file is too large: 4 MB at most".into()));
        }
        if place.is_dir() {
            return Err(bad("A folder has this name"));
        }
        self.room(path, bytes.len() as u64)?;
        if let Some(parent) = place.parent() {
            fs::create_dir_all(parent).map_err(|e| io("create the folder", e))?;
        }
        // Written beside the file and moved over it, so a power cut leaves the old or the new text.
        let mut name = place.file_name().unwrap_or_default().to_os_string();
        name.push(".part~");
        let temp = place.with_file_name(name);
        let written = fs::File::create(&temp).and_then(|mut file| {
            use std::io::Write;
            file.write_all(bytes)?;
            file.sync_all()
        });
        written.and_then(|_| fs::rename(&temp, &place)).map_err(|e| {
            let _ = fs::remove_file(&temp);
            io("save the file", e)
        })
    }

    /// Checks the limits for a file that is going to have `size` bytes: the number of files and
    /// their size together. Call it with `changing` held.
    fn room(&self, path: &str, size: u64) -> Result<(), Failure> {
        let entries = self.list();
        let old = entries.iter().find(|e| e.path == path).map(|e| e.size);
        if old.is_none() && entries.len() >= MAX_FILES {
            return Err(Failure(413, format!("There are too many files: {MAX_FILES} at most")));
        }
        let total: u64 = entries.iter().map(|e| e.size).sum::<u64>() - old.unwrap_or(0) + size;
        if total > MAX_TOTAL {
            return Err(Failure(413, "The files would take more than 64 MB together".into()));
        }
        Ok(())
    }

    /// Adds bytes to the end of a file, creating it when missing. The file may grow to MAX_FILE.
    pub fn append(&self, path: &str, bytes: &[u8]) -> Result<(), Failure> {
        use std::io::Write as _;
        let place = self.place(path)?;
        let _one = self.changing.lock().unwrap();
        if place.is_dir() {
            return Err(bad("A folder has this name"));
        }
        let size = fs::metadata(&place).map(|m| m.len()).unwrap_or(0) + bytes.len() as u64;
        if size > MAX_FILE as u64 {
            return Err(Failure(413, "The file would be too large: 4 MB at most".into()));
        }
        self.room(path, size)?;
        if let Some(parent) = place.parent() {
            fs::create_dir_all(parent).map_err(|e| io("create the folder", e))?;
        }
        fs::OpenOptions::new().append(true).create(true).open(&place).and_then(|mut f| f.write_all(bytes)).map_err(|e| io("save the file", e))
    }

    /// The files in one folder and the folders below it. An empty name lists everything; a folder
    /// that does not exist has no files.
    pub fn list_in(&self, folder: &str) -> Result<Vec<Entry>, Failure> {
        let folder = folder.strip_suffix('/').unwrap_or(folder);
        if folder.is_empty() {
            return Ok(self.list());
        }
        self.place(folder)?;
        let inside = format!("{folder}/");
        Ok(self.list().into_iter().filter(|e| e.path.starts_with(&inside)).collect())
    }

    /// Deletes one file. A folder is refused.
    pub fn delete_file(&self, path: &str) -> Result<(), Failure> {
        let place = self.place(path)?;
        let _one = self.changing.lock().unwrap();
        if place.is_dir() {
            return Err(bad("A folder has this name"));
        }
        fs::remove_file(&place).map_err(|e| io("delete", e))?;
        self.prune(&place);
        Ok(())
    }

    /// Deletes a file, or a folder with everything in it.
    pub fn delete(&self, path: &str) -> Result<(), Failure> {
        let place = self.place(path)?;
        let _one = self.changing.lock().unwrap();
        let result = if place.is_dir() { fs::remove_dir_all(&place) } else { fs::remove_file(&place) };
        result.map_err(|e| io("delete", e))?;
        self.prune(&place);
        Ok(())
    }

    /// Renames or moves a file or folder. Nothing is overwritten.
    pub fn rename(&self, from: &str, to: &str) -> Result<(), Failure> {
        let (old, new) = (self.place(from)?, self.place(to)?);
        let _one = self.changing.lock().unwrap();
        if !old.exists() {
            return Err(Failure(404, "The file does not exist".into()));
        }
        if new.exists() {
            return Err(Failure(409, "A file or folder with this name exists already".into()));
        }
        if new.starts_with(&old) {
            return Err(bad("A folder cannot be moved into itself"));
        }
        // Every file of a moved folder must still have a name the rules allow (depth, length),
        // or it could be listed but never opened, run or deleted again.
        if old.is_dir() {
            let inside = format!("{from}/");
            for entry in self.list() {
                if let Some(rest) = entry.path.strip_prefix(&inside) {
                    self.place(&format!("{to}/{rest}")).map_err(|_| bad("The folder cannot go there: a file in it would end up too deep or with too long a path"))?;
                }
            }
        }
        if let Some(parent) = new.parent() {
            fs::create_dir_all(parent).map_err(|e| io("create the folder", e))?;
        }
        fs::rename(&old, &new).map_err(|e| io("rename", e))?;
        self.prune(&old);
        Ok(())
    }

    /// Folders exist only while they hold a file: empty ones above `place` are removed.
    fn prune(&self, place: &Path) {
        let mut dir = place.parent();
        while let Some(d) = dir {
            if d == self.root || fs::remove_dir(d).is_err() {
                break;
            }
            dir = d.parent();
        }
    }

    /// Every script file with its text, for a run. Files that are not UTF-8 text are left out.
    pub fn scripts(&self) -> Vec<(String, String)> {
        self.list()
            .into_iter()
            .filter(|e| e.path.ends_with(".js") || e.path.ends_with(".mjs"))
            .filter_map(|e| {
                let text = String::from_utf8(self.read(&e.path).ok()?).ok()?;
                Some((e.path, text))
            })
            .collect()
    }
}

fn walk(root: &Path, dir: &Path, entries: &mut Vec<Entry>) {
    let Ok(read) = fs::read_dir(dir) else { return };
    for item in read.flatten() {
        let path = item.path();
        let Ok(meta) = item.metadata() else { continue };
        if meta.is_dir() {
            walk(root, &path, entries);
        } else if !path.to_string_lossy().ends_with('~') {
            let Ok(relative) = path.strip_prefix(root) else { continue };
            let modified = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_millis()).unwrap_or(0);
            entries.push(Entry { path: relative.to_string_lossy().replace('\\', "/"), size: meta.len(), modified });
        }
    }
}

//! The saved inputs of the scripts: what a user set in the editor's Inputs panel for the inputs a
//! script declares with `inputs({ ... })` of the library std/inputs.
//!
//! One JSON file in the app's data folder, beside the folder of the user's files
//! (localdata/inputs.json on the camera, which survives updates of the app): an object with one
//! member per script file, whose value is the object of that script's values. The editor sends only
//! the values that differ from the defaults, so a script without changes has no member.
//!
//! The host does not know the types or rules of the inputs: the panel checks a value before it is
//! saved, and the library checks it again when the script starts. Here the values are only kept,
//! as the JSON text they came in. A run gets them inside its copy of std/inputs.js (see `give`).

use crate::http::json;
use crate::packages::kv::parse;
use std::collections::BTreeMap;
use std::io::Write as _;
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};

/// Largest set of values of one script, as JSON text.
const MAX_VALUES: usize = 16 * 1024;
/// So many scripts can have saved values.
const MAX_SCRIPTS: usize = 200;
/// The library a run imports, and the place in it where the saved values go.
const LIBRARY: &str = "std/inputs.js";
const MARKER: &str = "/*@saved*/ null";

pub struct Inputs {
    file: PathBuf,
    /// Every script file with its values as JSON text. Held for a whole change, the write of the
    /// file included, so the file always follows the memory.
    values: Mutex<BTreeMap<String, String>>,
}

impl Inputs {
    /// Reads the file once. A missing file, or one that cannot be understood, means that no
    /// script has saved values: every script then runs with its defaults.
    pub fn open(file: &str) -> Inputs {
        let file = PathBuf::from(file);
        let values = match std::fs::read_to_string(&file) {
            Ok(text) => parse(&text).unwrap_or_else(|| {
                eprintln!("inputs: {} cannot be understood, the scripts use their defaults", file.display());
                BTreeMap::new()
            }),
            Err(_) => BTreeMap::new(),
        };
        Inputs { file, values: Mutex::new(values) }
    }

    /// A lock that a panic elsewhere cannot make unusable.
    fn lock(&self) -> MutexGuard<'_, BTreeMap<String, String>> {
        self.values.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The saved values of a script as JSON text: an object, empty when nothing is saved.
    pub fn get(&self, script: &str) -> String {
        self.lock().get(script).cloned().unwrap_or_else(|| "{}".into())
    }

    /// Saves the values of a script. `values` is the JSON text of an object; an empty object
    /// removes what was saved. The error is a sentence for the user.
    pub fn set(&self, script: &str, values: &str) -> Result<(), String> {
        let values = values.trim();
        if values.len() > MAX_VALUES {
            return Err(format!("The values are larger than {} KB", MAX_VALUES / 1024));
        }
        let Some(members) = parse(values) else {
            return Err("The values must be a JSON object".into());
        };
        let mut all = self.lock();
        let before = all.get(script).cloned();
        if members.is_empty() {
            if before.is_none() {
                return Ok(());
            }
            all.remove(script);
        } else {
            if before.is_none() && all.len() >= MAX_SCRIPTS {
                return Err(format!("{MAX_SCRIPTS} scripts have saved inputs already. Reset the inputs of one you no longer use"));
            }
            if before.as_deref() == Some(values) {
                return Ok(());
            }
            all.insert(script.to_string(), values.to_string());
        }
        self.save(&all).map_err(|e| {
            // The memory follows the file: without the write the old values stay.
            match before {
                Some(old) => all.insert(script.to_string(), old),
                None => all.remove(script),
            };
            format!("The camera could not save the inputs: {e}")
        })
    }

    /// A file or a folder was renamed: the values go with it, for a folder those of every script
    /// inside. `to` of `None` is a deleted file or folder.
    pub fn moved(&self, from: &str, to: Option<&str>) {
        let from = from.trim_matches('/');
        let inside = format!("{from}/");
        let mut all = self.lock();
        let hit: Vec<String> = all.keys().filter(|script| script.as_str() == from || script.starts_with(&inside)).cloned().collect();
        if hit.is_empty() {
            return;
        }
        for script in hit {
            if let (Some(values), Some(to)) = (all.remove(&script), to) {
                all.insert(format!("{to}{}", &script[from.len()..]), values);
            }
        }
        if let Err(e) = self.save(&all) {
            eprintln!("inputs: cannot save {}: {e}", self.file.display());
        }
    }

    /// Puts the saved values of the script that is about to run into the library the script
    /// imports them from. JSON is JavaScript, so the text goes in as it is.
    pub fn give(&self, entry: &str, files: &mut [(String, String)]) {
        let Some(values) = self.lock().get(entry).cloned() else { return };
        if let Some((_, text)) = files.iter_mut().find(|(path, _)| path == LIBRARY) {
            *text = text.replacen(MARKER, &values, 1);
        }
    }

    /// Writes the file: beside the old one first, then moved over it, so a power cut leaves the
    /// old or the new file. One member per line.
    fn save(&self, all: &BTreeMap<String, String>) -> std::io::Result<()> {
        let mut text = String::from("{\n");
        for (i, (script, values)) in all.iter().enumerate() {
            if i > 0 {
                text.push_str(",\n");
            }
            text.push_str(&json(script));
            text.push_str(": ");
            text.push_str(values);
        }
        text.push_str("\n}\n");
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

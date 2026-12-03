//! The db package, native side: local SQLite databases through the camera's own libsqlite3.
//! Signatures are from sqlite3.h (3.46.1 in ACAP Native SDK 12.5.0); only functions that SQLite
//! has had for many years are used. The library is opened at start (dlopen), never linked.
//!
//! - A database is one file, `<name>.db`, in one folder beside the user's files (localdata/db on
//!   the camera, which survives updates of the app). A script gives a name, never a path, and an
//!   authorizer refuses the SQL that could reach another file (ATTACH, VACUUM INTO) or change how
//!   the file is kept (most PRAGMAs).
//! - Every run has its own connections (`Session`, a field of the run's `State`): they are closed
//!   when the run ends, however it ends, and SQLite rolls back what was not committed. Two runs
//!   that open the same database have a connection each; SQLite's file locks keep them apart, and
//!   a busy handler waits up to `BUSY_WAIT` for the other one.
//! - A script cannot be interrupted inside a host call, so the busy handler waits in short steps
//!   and a progress handler ends a long statement when the run is stopped.
//! - Limits keep the camera safe: the size of a database, of a value and of a result, the page
//!   cache of a connection and the memory of the library as a whole.
//! - The journal mode and `synchronous` are SQLite's defaults (a rollback journal, full sync): the
//!   safest against a power cut, and one file per database. The price is two or three writes to
//!   the flash per transaction, so the docs tell scripts to group their inserts.
//!
//! With `--dev` the PC's own SQLite library is used (libsqlite3.so.0, winsqlite3.dll of Windows),
//! with the databases in build/dev-db. A PC without one has no db package.

use crate::bindings::host::db::sqlite as wit;
use crate::glib;
use crate::run::{Run, State};
use std::cell::Cell;
use std::collections::BTreeMap;
use std::ffi::{c_char, c_int, c_void, CStr, CString};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

/// Most databases one run has open at a time.
const MAX_OPEN: usize = 4;
/// Most databases in the folder.
const MAX_DATABASES: usize = 8;
/// Largest database file.
const MAX_SIZE: i64 = 16 * 1024 * 1024;
/// Longest name of a database.
const MAX_NAME: usize = 64;
/// Most rows of one result, and its largest size (names and values). The result crosses into the
/// engine and becomes script objects there; a run has 32 MB.
const MAX_ROWS: usize = 10_000;
const MAX_RESULT: usize = 4 * 1024 * 1024;
/// Largest text or blob SQLite handles on these connections, bound, stored or computed.
const MAX_VALUE: c_int = 4 * 1024 * 1024;
/// Longest SQL text.
const MAX_SQL: c_int = 100_000;
/// Page cache of one connection, in KB.
const CACHE_KB: u32 = 512;
/// What the library may allocate for all connections together (where it can be told, 3.31 on).
const HEAP: i64 = 16 * 1024 * 1024;
/// How long a statement waits for a database that another connection has locked, and the step.
const BUSY_WAIT: Duration = Duration::from_secs(5);
const BUSY_STEP: Duration = Duration::from_millis(20);
/// The progress handler looks for Stop every this many steps of SQLite's virtual machine.
const PROGRESS_STEPS: c_int = 1000;

// Our own error codes; 1 to 28 are SQLite's result codes.
const BAD_NAME: u32 = 100;
const NOT_OPEN: u32 = 101;
const TOO_MANY_OPEN: u32 = 102;
const TOO_MANY_DATABASES: u32 = 103;
const TOO_LARGE: u32 = 104;
const IN_USE: u32 = 105;
const NO_SUCH_DATABASE: u32 = 106;
const FOLDER_ERROR: u32 = 107;

// From sqlite3.h.
const SQLITE_OK: c_int = 0;
const SQLITE_ERROR: c_int = 1;
const SQLITE_BUSY: c_int = 5;
const SQLITE_LOCKED: c_int = 6;
const SQLITE_INTERRUPT: c_int = 9;
const SQLITE_FULL: c_int = 13;
const SQLITE_AUTH: c_int = 23;
const SQLITE_RANGE: c_int = 25;
const SQLITE_ROW: c_int = 100;
const SQLITE_DONE: c_int = 101;
const SQLITE_OPEN_READWRITE: c_int = 0x2;
const SQLITE_OPEN_CREATE: c_int = 0x4;
const SQLITE_LIMIT_LENGTH: c_int = 0;
const SQLITE_LIMIT_SQL_LENGTH: c_int = 1;
const SQLITE_INTEGER: c_int = 1;
const SQLITE_FLOAT: c_int = 2;
const SQLITE_TEXT: c_int = 3;
const SQLITE_BLOB: c_int = 4;
const SQLITE_DENY: c_int = 1;
const SQLITE_PRAGMA: c_int = 19;
const SQLITE_ATTACH: c_int = 24;
const SQLITE_FUNCTION: c_int = 31;

/// PRAGMAs a script may use, with or without a value: they describe the schema, check the file
/// or set what belongs to the script's own data.
const PRAGMAS: &[&str] = &[
    "application_id",
    "auto_vacuum",
    "case_sensitive_like",
    "defer_foreign_keys",
    "foreign_key_check",
    "foreign_key_list",
    "foreign_keys",
    "incremental_vacuum",
    "index_info",
    "index_list",
    "index_xinfo",
    "integrity_check",
    "optimize",
    "quick_check",
    "recursive_triggers",
    "table_info",
    "table_list",
    "table_xinfo",
    "user_version",
];
/// PRAGMAs a script may only read. Everything else (journal_mode = ..., max_page_count = ...,
/// busy_timeout, temp_store, ...) would undo what `Connection::open` sets up.
const PRAGMAS_READ: &[&str] = &[
    "cache_size",
    "collation_list",
    "compile_options",
    "data_version",
    "database_list",
    "encoding",
    "freelist_count",
    "function_list",
    "journal_mode",
    "max_page_count",
    "page_count",
    "page_size",
    "schema_version",
    "synchronous",
];

fn fail<T>(code: u32, message: impl Into<String>) -> Result<T, wit::Error> {
    Err(wit::Error { code, message: message.into() })
}

type Db = *mut c_void;
type Stmt = *mut c_void;

/// The functions looked up in the library. The pointers stay valid while the library is held.
struct Api {
    open: unsafe extern "C" fn(*const c_char, *mut Db, c_int, *const c_char) -> c_int,
    close: unsafe extern "C" fn(Db) -> c_int,
    errmsg: unsafe extern "C" fn(Db) -> *const c_char,
    limit: unsafe extern "C" fn(Db, c_int, c_int) -> c_int,
    busy_handler: unsafe extern "C" fn(Db, Option<unsafe extern "C" fn(*mut c_void, c_int) -> c_int>, *mut c_void) -> c_int,
    progress_handler: unsafe extern "C" fn(Db, c_int, Option<unsafe extern "C" fn(*mut c_void) -> c_int>, *mut c_void),
    #[allow(clippy::type_complexity)]
    set_authorizer: unsafe extern "C" fn(
        Db,
        Option<unsafe extern "C" fn(*mut c_void, c_int, *const c_char, *const c_char, *const c_char, *const c_char) -> c_int>,
        *mut c_void,
    ) -> c_int,
    prepare: unsafe extern "C" fn(Db, *const c_char, c_int, *mut Stmt, *mut *const c_char) -> c_int,
    finalize: unsafe extern "C" fn(Stmt) -> c_int,
    step: unsafe extern "C" fn(Stmt) -> c_int,
    bind_count: unsafe extern "C" fn(Stmt) -> c_int,
    // The last argument says who frees the value. It is always null here (SQLITE_STATIC): the
    // values outlive the statement.
    bind_text: unsafe extern "C" fn(Stmt, c_int, *const c_char, c_int, *const c_void) -> c_int,
    bind_blob: unsafe extern "C" fn(Stmt, c_int, *const c_void, c_int, *const c_void) -> c_int,
    bind_int64: unsafe extern "C" fn(Stmt, c_int, i64) -> c_int,
    bind_double: unsafe extern "C" fn(Stmt, c_int, f64) -> c_int,
    bind_null: unsafe extern "C" fn(Stmt, c_int) -> c_int,
    column_count: unsafe extern "C" fn(Stmt) -> c_int,
    column_name: unsafe extern "C" fn(Stmt, c_int) -> *const c_char,
    column_type: unsafe extern "C" fn(Stmt, c_int) -> c_int,
    column_int64: unsafe extern "C" fn(Stmt, c_int) -> i64,
    column_double: unsafe extern "C" fn(Stmt, c_int) -> f64,
    column_text: unsafe extern "C" fn(Stmt, c_int) -> *const u8,
    column_blob: unsafe extern "C" fn(Stmt, c_int) -> *const c_void,
    column_bytes: unsafe extern "C" fn(Stmt, c_int) -> c_int,
    total_changes: unsafe extern "C" fn(Db) -> c_int,
    last_insert_rowid: unsafe extern "C" fn(Db) -> i64,
    _library: libloading::Library,
}

/// The opened library, the folder of the databases, and who has which database open.
pub struct Sqlite {
    api: Api,
    folder: PathBuf,
    /// How many connections each database has, over all runs. Held while a database is opened
    /// or deleted, so a file is never deleted under a connection.
    open: Mutex<BTreeMap<String, usize>>,
}

/// What a run holds of this package.
pub type Handle = Arc<Sqlite>;

/// Opens the package: the camera's SQLite library, or the PC's own for work on a PC. `folder` is
/// where the databases are kept.
pub fn open(dev: bool, folder: &str) -> Result<Handle, String> {
    let names: &[&str] = if dev { &["libsqlite3.so.0", "winsqlite3.dll", "sqlite3.dll", "libsqlite3.dylib"] } else { &["libsqlite3.so.0"] };
    let mut library = Err(String::new());
    for name in names {
        library = glib::open(name);
        if library.is_ok() {
            break;
        }
    }
    let library = library.map_err(|e| if dev { format!("this PC has no SQLite library ({})", names.join(", ")) } else { e })?;
    let api = unsafe {
        let threadsafe: unsafe extern "C" fn() -> c_int = glib::symbol(&library, "sqlite3_threadsafe")?;
        // Every run works on its own thread with its own connections.
        if threadsafe() == 0 {
            return Err("the SQLite library is built without thread safety".into());
        }
        let version: unsafe extern "C" fn() -> *const c_char = glib::symbol(&library, "sqlite3_libversion")?;
        eprintln!("db: SQLite {}, databases in {folder}", CStr::from_ptr(version()).to_string_lossy());
        // Not in old libraries, and only a second line of defence: without it the limits of each
        // connection still hold.
        if let Ok(heap_limit) = glib::symbol::<unsafe extern "C" fn(i64) -> i64>(&library, "sqlite3_hard_heap_limit64") {
            heap_limit(HEAP);
        }
        Api {
            open: glib::symbol(&library, "sqlite3_open_v2")?,
            close: glib::symbol(&library, "sqlite3_close")?,
            errmsg: glib::symbol(&library, "sqlite3_errmsg")?,
            limit: glib::symbol(&library, "sqlite3_limit")?,
            busy_handler: glib::symbol(&library, "sqlite3_busy_handler")?,
            progress_handler: glib::symbol(&library, "sqlite3_progress_handler")?,
            set_authorizer: glib::symbol(&library, "sqlite3_set_authorizer")?,
            prepare: glib::symbol(&library, "sqlite3_prepare_v2")?,
            finalize: glib::symbol(&library, "sqlite3_finalize")?,
            step: glib::symbol(&library, "sqlite3_step")?,
            bind_count: glib::symbol(&library, "sqlite3_bind_parameter_count")?,
            bind_text: glib::symbol(&library, "sqlite3_bind_text")?,
            bind_blob: glib::symbol(&library, "sqlite3_bind_blob")?,
            bind_int64: glib::symbol(&library, "sqlite3_bind_int64")?,
            bind_double: glib::symbol(&library, "sqlite3_bind_double")?,
            bind_null: glib::symbol(&library, "sqlite3_bind_null")?,
            column_count: glib::symbol(&library, "sqlite3_column_count")?,
            column_name: glib::symbol(&library, "sqlite3_column_name")?,
            column_type: glib::symbol(&library, "sqlite3_column_type")?,
            column_int64: glib::symbol(&library, "sqlite3_column_int64")?,
            column_double: glib::symbol(&library, "sqlite3_column_double")?,
            column_text: glib::symbol(&library, "sqlite3_column_text")?,
            column_blob: glib::symbol(&library, "sqlite3_column_blob")?,
            column_bytes: glib::symbol(&library, "sqlite3_column_bytes")?,
            total_changes: glib::symbol(&library, "sqlite3_total_changes")?,
            last_insert_rowid: glib::symbol(&library, "sqlite3_last_insert_rowid")?,
            _library: library,
        }
    };
    let folder = PathBuf::from(folder);
    std::fs::create_dir_all(&folder).map_err(|e| format!("{}: {e}", folder.display()))?;
    Ok(Arc::new(Sqlite { api, folder, open: Mutex::new(BTreeMap::new()) }))
}

impl Sqlite {
    /// A lock that a panic elsewhere cannot make unusable.
    fn lock(&self) -> MutexGuard<'_, BTreeMap<String, usize>> {
        self.open.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn file(&self, name: &str) -> PathBuf {
        self.folder.join(format!("{name}.db"))
    }

    /// The databases in the folder, sorted by name.
    fn list(&self) -> Result<Vec<wit::Database>, wit::Error> {
        let folder = |e: std::io::Error| wit::Error { code: FOLDER_ERROR, message: format!("The folder of the databases cannot be read: {e}") };
        let mut list = Vec::new();
        for entry in std::fs::read_dir(&self.folder).map_err(folder)? {
            let entry = entry.map_err(folder)?;
            let file = entry.file_name();
            let Some(name) = file.to_str().and_then(|f| f.strip_suffix(".db")) else { continue };
            if check_name(name).is_ok() {
                list.push(wit::Database { name: name.to_string(), size: entry.metadata().map(|m| m.len()).unwrap_or(0) as f64 });
            }
        }
        list.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(list)
    }
}

fn check_name(name: &str) -> Result<(), wit::Error> {
    let ok = !name.is_empty() && name.len() <= MAX_NAME && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    if !ok {
        return fail(BAD_NAME, format!("The name of a database is 1 to {MAX_NAME} letters, digits, \"_\" or \"-\""));
    }
    Ok(())
}

/// What the busy and the progress handler of a connection look at. They run on the run's own
/// thread, inside a call of `Connection::run`.
struct Watch {
    run: Arc<Run>,
    /// When the current call started.
    since: Cell<Instant>,
}

/// The database is locked by another connection: wait a little and try again, until the time is
/// up or the run is stopped.
unsafe extern "C" fn busy(watch: *mut c_void, _tries: c_int) -> c_int {
    let watch = &*(watch as *const Watch);
    if watch.run.stopping() || watch.since.get().elapsed() >= BUSY_WAIT {
        return 0;
    }
    std::thread::sleep(BUSY_STEP);
    1
}

/// Called by SQLite while a statement runs: anything but 0 ends the statement (SQLITE_INTERRUPT).
unsafe extern "C" fn progress(watch: *mut c_void) -> c_int {
    (*(watch as *const Watch)).run.stopping() as c_int
}

/// Called by SQLite while it compiles a statement, once for everything the statement would do.
/// Refused: a file of the script's choosing (ATTACH; VACUUM INTO attaches too. The empty name is
/// the temporary file a plain VACUUM works in), loading code, and the PRAGMAs not listed above.
unsafe extern "C" fn authorize(_: *mut c_void, action: c_int, first: *const c_char, second: *const c_char, _: *const c_char, _: *const c_char) -> c_int {
    let text = |p: *const c_char| if p.is_null() { None } else { CStr::from_ptr(p).to_str().ok() };
    let allowed = match action {
        SQLITE_ATTACH => text(first) == Some(""),
        SQLITE_PRAGMA => text(first).is_some_and(|name| {
            let name = name.to_ascii_lowercase();
            PRAGMAS.contains(&name.as_str()) || (second.is_null() && PRAGMAS_READ.contains(&name.as_str()))
        }),
        SQLITE_FUNCTION => !text(second).is_some_and(|name| name.eq_ignore_ascii_case("load_extension")),
        _ => true,
    };
    if allowed {
        SQLITE_OK
    } else {
        SQLITE_DENY
    }
}

/// One open database of one run. Dropping it closes the database, which rolls back a
/// transaction that was not committed.
struct Connection {
    name: String,
    db: Db,
    lib: Arc<Sqlite>,
    /// Boxed: the handlers of the connection hold its address.
    watch: Box<Watch>,
}

// Used only by the thread of its run.
unsafe impl Send for Connection {}

impl Drop for Connection {
    fn drop(&mut self) {
        // Every statement is finalized when its call returns, so the close cannot be refused.
        unsafe { (self.lib.api.close)(self.db) };
        let mut open = self.lib.lock();
        if let Some(count) = open.get_mut(&self.name) {
            *count -= 1;
            if *count == 0 {
                open.remove(&self.name);
            }
        }
    }
}

/// A compiled statement, finalized when dropped.
struct Statement<'a>(Stmt, &'a Api);

impl Drop for Statement<'_> {
    fn drop(&mut self) {
        unsafe { (self.1.finalize)(self.0) };
    }
}

/// The message SQLite keeps for the last failed call of a connection, copied.
unsafe fn message(api: &Api, db: Db) -> String {
    if db.is_null() {
        return "out of memory".into();
    }
    CStr::from_ptr((api.errmsg)(db)).to_string_lossy().into_owned()
}

/// A result code of SQLite with the connection's message, as the script gets it.
unsafe fn failure(api: &Api, db: Db, rc: c_int) -> wit::Error {
    let text = message(api, db);
    // The low byte is the code; the rest, if there, says more about the same thing.
    let code = rc & 0xff;
    let message = match code {
        SQLITE_BUSY | SQLITE_LOCKED => format!("The database is busy in another script ({text})"),
        SQLITE_INTERRUPT => "The run was stopped".to_string(),
        SQLITE_FULL => format!("The database is full, {} MB at most, or the camera's flash is ({text})", MAX_SIZE / 1024 / 1024),
        SQLITE_AUTH => format!("This statement is not allowed in a script ({text})"),
        _ => text,
    };
    wit::Error { code: code as u32, message }
}

impl Connection {
    /// Opens the database `name`, creating its file when it does not exist, and sets the
    /// connection up: handlers, limits, then the authorizer.
    fn open(lib: Arc<Sqlite>, name: &str, run: Arc<Run>) -> Result<Connection, wit::Error> {
        let path = lib.file(name);
        let c_path = path.to_str().and_then(|p| CString::new(p).ok()).ok_or_else(|| wit::Error { code: FOLDER_ERROR, message: "The folder of the databases has a name SQLite cannot take".into() })?;
        let mut open = lib.lock();
        if !path.exists() && lib.list()?.len() >= MAX_DATABASES {
            return fail(TOO_MANY_DATABASES, format!("The camera holds {MAX_DATABASES} databases already: remove one with db.remove"));
        }
        let mut db: Db = std::ptr::null_mut();
        let connection = unsafe {
            let rc = (lib.api.open)(c_path.as_ptr(), &mut db, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE, std::ptr::null());
            if rc != SQLITE_OK {
                let error = failure(&lib.api, db, rc);
                // SQLite gives a handle even when the open failed, to read the message from.
                if !db.is_null() {
                    (lib.api.close)(db);
                }
                return Err(error);
            }
            *open.entry(name.to_string()).or_insert(0) += 1;
            drop(open);
            // From here on dropping the connection closes the database.
            let connection = Connection { name: name.to_string(), db, lib, watch: Box::new(Watch { run, since: Cell::new(Instant::now()) }) };
            let api = &connection.lib.api;
            let watch = &*connection.watch as *const Watch as *mut c_void;
            (api.busy_handler)(db, Some(busy), watch);
            (api.progress_handler)(db, PROGRESS_STEPS, Some(progress), watch);
            (api.limit)(db, SQLITE_LIMIT_LENGTH, MAX_VALUE);
            (api.limit)(db, SQLITE_LIMIT_SQL_LENGTH, MAX_SQL);
            connection
        };
        connection.run(&format!("PRAGMA cache_size=-{CACHE_KB}"), &[], None)?;
        // The size limit is counted in pages. Reading the page size reads the file, so a file
        // that is not a database is refused here.
        let mut rows = Vec::new();
        connection.run("PRAGMA page_size", &[], Some(&mut rows))?;
        let page = match rows.first().and_then(|row| row.first()) {
            Some((_, wit::Value::Number(size))) if *size >= 512.0 => *size as i64,
            _ => 4096,
        };
        connection.run(&format!("PRAGMA max_page_count={}", MAX_SIZE / page), &[], None)?;
        // Last, so the lines above are not held to the rules for scripts.
        unsafe { (connection.lib.api.set_authorizer)(connection.db, Some(authorize), std::ptr::null_mut()) };
        Ok(connection)
    }

    /// Runs one statement. With `rows` its rows are collected, up to the limits; without, rows
    /// are passed over.
    fn run(&self, sql: &str, params: &[wit::Value], mut rows: Option<&mut Vec<wit::Row>>) -> Result<(), wit::Error> {
        let api = &self.lib.api;
        self.watch.since.set(Instant::now());
        unsafe {
            let text = sql.as_bytes();
            // Longer than SQLite's limit (MAX_SQL) is refused by prepare; the cast cannot wrap below that.
            let length = text.len().min(c_int::MAX as usize) as c_int;
            let mut stmt: Stmt = std::ptr::null_mut();
            let mut tail: *const c_char = std::ptr::null();
            let rc = (api.prepare)(self.db, text.as_ptr().cast(), length, &mut stmt, &mut tail);
            if rc != SQLITE_OK {
                return Err(failure(api, self.db, rc));
            }
            if stmt.is_null() {
                return fail(SQLITE_ERROR as u32, "The SQL holds no statement");
            }
            let statement = Statement(stmt, api);

            // One statement per call: after it there may only be space and comments.
            let used = (tail as usize).saturating_sub(text.as_ptr() as usize).min(text.len());
            let rest = &text[used..];
            if !rest.is_empty() {
                let mut second: Stmt = std::ptr::null_mut();
                let rc = (api.prepare)(self.db, rest.as_ptr().cast(), rest.len() as c_int, &mut second, std::ptr::null_mut());
                if !second.is_null() {
                    (api.finalize)(second);
                }
                if rc != SQLITE_OK || !second.is_null() {
                    return fail(SQLITE_ERROR as u32, "One statement per call: the SQL holds more than one");
                }
            }

            let wanted = (api.bind_count)(stmt) as usize;
            if wanted != params.len() {
                return fail(SQLITE_RANGE as u32, format!("The statement has {wanted} placeholder(s), but {} value(s) were given", params.len()));
            }
            for (i, value) in params.iter().enumerate() {
                let at = i as c_int + 1;
                let rc = match value {
                    wit::Value::Text(t) => (api.bind_text)(stmt, at, t.as_ptr().cast(), t.len().min(c_int::MAX as usize) as c_int, std::ptr::null()),
                    // A whole number that a script number holds exactly is an INTEGER.
                    wit::Value::Number(n) if n.fract() == 0.0 && n.abs() <= 9_007_199_254_740_992.0 => (api.bind_int64)(stmt, at, *n as i64),
                    wit::Value::Number(n) => (api.bind_double)(stmt, at, *n),
                    wit::Value::Bytes(b) => (api.bind_blob)(stmt, at, b.as_ptr().cast(), b.len().min(c_int::MAX as usize) as c_int, std::ptr::null()),
                    wit::Value::Nothing => (api.bind_null)(stmt, at),
                };
                if rc != SQLITE_OK {
                    return Err(failure(api, self.db, rc));
                }
            }

            let mut names: Vec<String> = Vec::new();
            let mut size = 0;
            loop {
                match (api.step)(stmt) {
                    SQLITE_DONE => break,
                    SQLITE_ROW => {
                        let Some(rows) = rows.as_deref_mut() else { continue };
                        if rows.len() >= MAX_ROWS {
                            return fail(TOO_LARGE, format!("The result has more than {MAX_ROWS} rows: read it in parts with LIMIT and OFFSET"));
                        }
                        if names.is_empty() {
                            for i in 0..(api.column_count)(stmt) {
                                let name = (api.column_name)(stmt, i);
                                names.push(if name.is_null() { String::new() } else { CStr::from_ptr(name).to_string_lossy().into_owned() });
                            }
                        }
                        // Every value is copied: SQLite's own memory is gone with the next step.
                        let mut row = Vec::with_capacity(names.len());
                        for (i, name) in names.iter().enumerate() {
                            let i = i as c_int;
                            let value = match (api.column_type)(stmt, i) {
                                SQLITE_INTEGER => wit::Value::Number((api.column_int64)(stmt, i) as f64),
                                SQLITE_FLOAT => wit::Value::Number((api.column_double)(stmt, i)),
                                SQLITE_TEXT => {
                                    // The pointer first, then the length that belongs to it.
                                    let data = (api.column_text)(stmt, i);
                                    let length = (api.column_bytes)(stmt, i).max(0) as usize;
                                    let bytes = if data.is_null() { &[][..] } else { std::slice::from_raw_parts(data, length) };
                                    wit::Value::Text(String::from_utf8_lossy(bytes).into_owned())
                                }
                                SQLITE_BLOB => {
                                    let data = (api.column_blob)(stmt, i) as *const u8;
                                    let length = (api.column_bytes)(stmt, i).max(0) as usize;
                                    wit::Value::Bytes(if data.is_null() { Vec::new() } else { std::slice::from_raw_parts(data, length).to_vec() })
                                }
                                _ => wit::Value::Nothing,
                            };
                            size += name.len() + 16 + match &value {
                                wit::Value::Text(t) => t.len(),
                                wit::Value::Bytes(b) => b.len(),
                                _ => 0,
                            };
                            row.push((name.clone(), value));
                        }
                        if size > MAX_RESULT {
                            return fail(TOO_LARGE, format!("The result is larger than {} MB: read it in parts with LIMIT and OFFSET", MAX_RESULT / 1024 / 1024));
                        }
                        rows.push(row);
                    }
                    rc => return Err(failure(api, self.db, rc)),
                }
            }
            drop(statement);
            Ok(())
        }
    }
}

/// The databases one run has open. A field of the run's `State`: when the run ends, however it
/// ends, the state is dropped and every database is closed.
#[derive(Default)]
pub struct Session {
    open: Vec<Connection>,
}

fn handle(state: &State) -> Result<&Handle, wit::Error> {
    state.packages.db.as_ref().ok_or_else(|| wit::Error { code: 0, message: "db is not available on this device".into() })
}

/// The connection of this run to the database `name`.
fn connection<'a>(state: &'a State, name: &str) -> Result<&'a Connection, wit::Error> {
    handle(state)?;
    check_name(name)?;
    match state.db.open.iter().find(|c| c.name == name) {
        Some(connection) => Ok(connection),
        None => fail(NOT_OPEN, format!("The database {name} is not open in this script: call db.open(\"{name}\") first")),
    }
}

impl wit::Host for State {
    fn open(&mut self, name: String) -> Result<(), wit::Error> {
        let lib = handle(self)?.clone();
        check_name(&name)?;
        if self.db.open.iter().any(|c| c.name == name) {
            return Ok(());
        }
        if self.db.open.len() >= MAX_OPEN {
            return fail(TOO_MANY_OPEN, format!("This script has {MAX_OPEN} databases open already: close one with db.close"));
        }
        let connection = Connection::open(lib, &name, self.run())?;
        self.db.open.push(connection);
        Ok(())
    }

    fn exec(&mut self, name: String, sql: String, params: Option<Vec<wit::Value>>) -> Result<wit::ExecResult, wit::Error> {
        let connection = connection(self, &name)?;
        let api = &connection.lib.api;
        let before = unsafe { (api.total_changes)(connection.db) };
        connection.run(&sql, params.as_deref().unwrap_or(&[]), None)?;
        let (after, last_id) = unsafe { ((api.total_changes)(connection.db), (api.last_insert_rowid)(connection.db)) };
        Ok(wit::ExecResult { changes: after.wrapping_sub(before) as f64, last_id: last_id as f64 })
    }

    fn query(&mut self, name: String, sql: String, params: Option<Vec<wit::Value>>) -> Result<Vec<wit::Row>, wit::Error> {
        let connection = connection(self, &name)?;
        let mut rows = Vec::new();
        connection.run(&sql, params.as_deref().unwrap_or(&[]), Some(&mut rows))?;
        Ok(rows)
    }

    fn close(&mut self, name: String) -> Result<(), wit::Error> {
        handle(self)?;
        check_name(&name)?;
        self.db.open.retain(|c| c.name != name);
        Ok(())
    }

    fn list(&mut self) -> Result<Vec<wit::Database>, wit::Error> {
        handle(self)?.list()
    }

    fn remove(&mut self, name: String) -> Result<(), wit::Error> {
        let lib = handle(self)?.clone();
        check_name(&name)?;
        // This run's own connection is closed first; one of another run keeps the database.
        self.db.open.retain(|c| c.name != name);
        let open = lib.lock();
        if open.contains_key(&name) {
            return fail(IN_USE, format!("The database {name} is open in another script"));
        }
        let file = lib.file(&name);
        match std::fs::remove_file(&file) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return fail(NO_SUCH_DATABASE, format!("There is no database {name}")),
            Err(e) => return fail(FOLDER_ERROR, format!("The database {name} could not be removed: {e}")),
        }
        // A journal that a power cut left behind must not meet a new database of the same name.
        let mut journal = file.into_os_string();
        journal.push("-journal");
        let _ = std::fs::remove_file(journal);
        Ok(())
    }
}

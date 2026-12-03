// Keep a log of runs in a database. A database is one SQLite file on the camera that stays
// between runs and restarts of the app. Every run adds a row and shows the newest five.
const name = "example";

function main() {
  let err = db.open(name);
  if (err) return err;
  // One statement per call. IF NOT EXISTS makes the table on the first run only.
  [, err] = db.exec(name, "CREATE TABLE IF NOT EXISTS runs (id INTEGER PRIMARY KEY, at TEXT NOT NULL, note TEXT)");
  if (err) return err;

  // The values go in the list, a "?" marks their place: no quoting, no SQL injection.
  const [done, failed] = db.exec(name, "INSERT INTO runs (at, note) VALUES (?, ?)", [new Date().toISOString(), "started from the editor"]);
  if (failed) return failed;
  log.info("Added row " + done.lastId);

  // Rows come back as objects with the column names as keys.
  const [rows, bad] = db.query(name, "SELECT id, at, note FROM runs ORDER BY id DESC LIMIT ?", [5]);
  if (bad) return bad;
  for (const row of rows) log.info(row.id + "  " + row.at + "  " + row.note);

  const [count, worse] = db.query(name, "SELECT COUNT(*) AS n FROM runs");
  if (worse) return worse;
  log.info("Rows in all: " + count[0].n);
  return null;
}

const err = main();
if (err) log.error("db: " + err.message + " (code " + err.code + ")");
// To start over: db.remove("example");

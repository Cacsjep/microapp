// Many inserts in one transaction, then a report made by SQL. The databases live in the camera's
// flash memory: BEGIN ... COMMIT writes once for all rows, where single inserts write once per row.
const name = "example";

/**
 * Runs a statement and throws when it fails, which keeps the steps below short.
 * @param {string} sql
 * @param {(string | number | null)[]} [params]
 */
function run(sql, params) {
  const [done, err] = db.exec(name, sql, params);
  if (err) throw new Error(err.message + " (code " + err.code + ")");
  return done;
}

const err = db.open(name);
if (err) throw new Error(err.message);
run("CREATE TABLE IF NOT EXISTS readings (id INTEGER PRIMARY KEY, sensor TEXT NOT NULL, value REAL NOT NULL, at INTEGER NOT NULL)");
run("CREATE INDEX IF NOT EXISTS readings_sensor ON readings (sensor)");

// BEGIN IMMEDIATE takes the database for writing at once. Another script that writes to it
// waits up to 5 seconds for the COMMIT.
run("BEGIN IMMEDIATE");
try {
  for (let i = 0; i < 100; i++) {
    const sensor = ["door", "gate", "yard"][i % 3];
    run("INSERT INTO readings (sensor, value, at) VALUES (?, ?, ?)", [sensor, Math.round(Math.random() * 1000) / 10, Date.now()]);
  }
  run("COMMIT");
} catch (e) {
  // Nothing of a failed batch stays.
  db.exec(name, "ROLLBACK");
  throw e;
}

// Let SQL count: one small result instead of every row.
const [report, failed] = db.query(name, "SELECT sensor, COUNT(*) AS n, ROUND(AVG(value), 1) AS average, MAX(value) AS top FROM readings GROUP BY sensor ORDER BY sensor");
if (failed) {
  log.error(failed.message);
} else {
  for (const row of report) log.info(row.sensor + ": " + row.n + " readings, average " + row.average + ", highest " + row.top);
}

// Keep the table small: drop what is older than a day.
const old = run("DELETE FROM readings WHERE at < ?", [Date.now() - 24 * 60 * 60 * 1000]);
log.info("Removed " + old.changes + " old readings");

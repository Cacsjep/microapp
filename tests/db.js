// Test of the db package: every function, the error cases and the limits.
// Run: node scripts/camrun.mjs tests/db.js
// Every database of the test has a name that starts with "test-db-" and is removed at the end,
// except "test-db-left": the test leaves it open with a transaction that is not committed, and
// the next run checks that the end of the run closed it and rolled the transaction back.
// Not covered here, because they need a second script or a Stop: a database that is busy in
// another script (code 5), db.remove of a database that another script has open (code 105), and
// Stop during a long statement.
import { test, assert, summary } from "std/test";

const A = "test-db-a";
const LEFT = "test-db-left";
/** @param {{ code: number } | null} err */
const code = (err) => (err ? err.code : null);
/**
 * @param {string} sql
 * @param {(string | number | Uint8Array | null)[]} [params]
 */
const run = (sql, params) => assert.value(db.exec(A, sql, params), sql);
/**
 * @param {string} sql
 * @param {(string | number | Uint8Array | null)[]} [params]
 */
const rows = (sql, params) => assert.value(db.query(A, sql, params), sql);
const mine = () => assert.value(db.list(), "list").filter((d) => d.name.startsWith("test-db-"));
// On a PC (--dev) the param stand-in answers with a "(fake)" camera. Checks that write a lot run only there.
const onPc = typeof param === "object" && String(param.get("root.Brand.ProdShortName")[0]).includes("(fake)");

test("what the run before left open was closed and rolled back", () => {
  const before = mine().some((d) => d.name === LEFT);
  assert.noError(db.open(LEFT), "open");
  if (before) {
    const [found, err] = db.query(LEFT, "SELECT n FROM kept ORDER BY n");
    assert.noError(err, "the committed table is there");
    assert.equal(found, [{ n: 1 }], "only the committed row: the open transaction of the last run was rolled back");
    log.info("test-db-left from the run before: committed row kept, uncommitted row gone");
  } else {
    log.info("first run: test-db-left is made now and checked by the next run");
  }
  // Removing it shows that no connection of the run before is left: that would be code 105.
  assert.noError(db.remove(LEFT), "remove of the database the last run left open");
});

test("leftovers of a failed run are removed", () => {
  for (const d of mine()) assert.noError(db.remove(d.name), "remove " + d.name);
  assert.equal(mine(), []);
});

test("open creates a database, list shows it, open again is fine", () => {
  assert.noError(db.open(A), "open");
  assert.noError(db.open(A), "open of an open database");
  const listed = mine();
  assert.equal(listed.map((d) => d.name), [A]);
  assert.equal(typeof listed[0].size, "number");
  const version = assert.value(db.query(A, "SELECT sqlite_version() AS version"), "version");
  log.info("SQLite " + version[0].version);
});

test("create a table, insert with values of every kind", () => {
  const made = run("CREATE TABLE things (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, amount, data)");
  assert.equal(made.changes, 0, "CREATE TABLE changes no rows");
  const first = run("INSERT INTO things (name, amount, data) VALUES (?, ?, ?)", ["door", 3, null]);
  assert.equal([first.changes, first.lastId], [1, 1], "the first insert");
  const second = run("INSERT INTO things (name, amount, data) VALUES (?, ?, ?)", ["gate åäö 'quoted' \"x\"; DROP TABLE things; --", 2.5, new Uint8Array([0, 1, 2, 255])]);
  assert.equal([second.changes, second.lastId], [1, 2], "the second insert");
  run("INSERT INTO things (name, amount, data) VALUES (?, ?, ?)", ["", 2 ** 53, new Uint8Array(0)]);
  run("INSERT INTO things (name, amount, data) VALUES (?, ?, ?)", ["text amount", "3", ""]);
  assert.ok(Object.isFrozen(first), "the result of exec is read-only");
});

test("query returns the rows as objects, each value as it was stored", () => {
  const all = rows("SELECT id, name, amount, data, typeof(amount) AS kind, typeof(data) AS datakind FROM things ORDER BY id");
  assert.equal(all.length, 4);
  assert.equal(all[0], { id: 1, name: "door", amount: 3, data: null, kind: "integer", datakind: "null" });
  assert.equal(all[1].name, "gate åäö 'quoted' \"x\"; DROP TABLE things; --", "a value with quotes and SQL in it is only a value");
  assert.equal([all[1].amount, all[1].kind, all[1].datakind], [2.5, "real", "blob"]);
  assert.ok(all[1].data instanceof Uint8Array, "a BLOB is a Uint8Array");
  assert.equal(Array.from(/** @type {Uint8Array} */ (all[1].data)), [0, 1, 2, 255]);
  assert.equal([all[2].name, all[2].amount, all[2].kind], ["", 2 ** 53, "integer"], "empty text, and a whole number up to 2^53");
  assert.equal(/** @type {Uint8Array} */ (all[2].data).length, 0, "an empty BLOB");
  assert.equal([all[3].amount, all[3].kind, all[3].data, all[3].datakind], ["3", "text", "", "text"], "text stays text");
});

test("placeholders in WHERE, no rows, columns of the same name, exec of a SELECT", () => {
  assert.equal(rows("SELECT name FROM things WHERE amount > ? AND amount < ? ORDER BY name", [2, 4]), [{ name: "door" }, { name: "gate åäö 'quoted' \"x\"; DROP TABLE things; --" }]);
  assert.equal(rows("SELECT name FROM things WHERE id = ?", [99]), [], "no rows is an empty list");
  assert.equal(rows("SELECT 1 AS a, 2 AS a"), [{ a: 2 }], "the last column of a name wins");
  assert.equal(rows("SELECT COUNT(*) AS n, SUM(id) AS total FROM things"), [{ n: 4, total: 10 }]);
  assert.equal(run("SELECT * FROM things").changes, 0, "exec passes over the rows of a SELECT");
  assert.equal(rows("SELECT ? AS a, ? AS b -- a comment after the statement", ["x", null]), [{ a: "x", b: null }]);
});

test("update and delete say how many rows they changed", () => {
  assert.equal(run("UPDATE things SET amount = amount + 1 WHERE id <= ?", [2]).changes, 2);
  assert.equal(rows("SELECT amount FROM things WHERE id = 1"), [{ amount: 4 }]);
  assert.equal(run("UPDATE things SET amount = 0 WHERE id = 99").changes, 0, "no row matched");
  assert.equal(run("DELETE FROM things WHERE name = ?", ["text amount"]).changes, 1);
  assert.equal(rows("SELECT COUNT(*) AS n FROM things"), [{ n: 3 }]);
});

test("a transaction: 500 inserts and COMMIT, then ROLLBACK undoes", () => {
  run("CREATE TABLE numbers (n INTEGER PRIMARY KEY, square INTEGER)");
  run("BEGIN IMMEDIATE");
  for (let n = 1; n <= 500; n++) run("INSERT INTO numbers (n, square) VALUES (?, ?)", [n, n * n]);
  run("COMMIT");
  assert.equal(rows("SELECT COUNT(*) AS n, MAX(square) AS top FROM numbers"), [{ n: 500, top: 250000 }]);
  run("BEGIN");
  assert.equal(run("DELETE FROM numbers").changes, 500);
  run("ROLLBACK");
  assert.equal(rows("SELECT COUNT(*) AS n FROM numbers"), [{ n: 500 }], "ROLLBACK brought the rows back");
  assert.equal(rows("SELECT n, square FROM numbers WHERE n > ? ORDER BY n LIMIT 2 OFFSET 1", [10]), [{ n: 12, square: 144 }, { n: 13, square: 169 }]);
});

test("RETURNING gives the new row to query (SQLite 3.35 and later)", () => {
  const [major, minor] = String(rows("SELECT sqlite_version() AS v")[0].v).split(".").map(Number);
  if (major === 3 && minor < 35) {
    log.info("skip: this SQLite has no RETURNING");
  } else {
    assert.equal(rows("INSERT INTO numbers (n, square) VALUES (?, ?) RETURNING n, square", [501, 251001]), [{ n: 501, square: 251001 }]);
    assert.equal(run("DELETE FROM numbers WHERE n = 501").changes, 1);
  }
});

test("SQL errors are values: wrong SQL 1, constraint 19, wrong number of values 25", () => {
  const [none, wrong] = db.query(A, "SELEKT 1");
  assert.equal([none, code(wrong)], [null, 1]);
  assert.ok(!!wrong && wrong.message.includes("SELEKT"), "the message names the place: " + (wrong && wrong.message));
  assert.equal(code(db.query(A, "SELECT * FROM nowhere")[1]), 1, "no such table");
  assert.equal(code(db.exec(A, "INSERT INTO things (name) VALUES (?)", ["door"])[1]), 19, "UNIQUE");
  assert.equal(code(db.exec(A, "INSERT INTO things (name) VALUES (?)", [null])[1]), 19, "NOT NULL");
  assert.equal(code(db.exec(A, "INSERT INTO things (name) VALUES (?)")[1]), 25, "a value is missing");
  assert.equal(code(db.exec(A, "INSERT INTO things (name) VALUES (?)", ["a", "b"])[1]), 25, "a value too many");
  assert.equal(code(db.query(A, "SELECT 1", [1])[1]), 25, "a value without a placeholder");
  assert.equal(code(db.exec(A, "")[1]), 1, "no statement");
  assert.equal(code(db.exec(A, "  -- only a comment")[1]), 1, "only a comment");
  assert.equal(code(db.exec(A, "DELETE FROM things; DELETE FROM numbers")[1]), 1, "two statements in one call");
  assert.equal(rows("SELECT (SELECT COUNT(*) FROM things) AS t, (SELECT COUNT(*) FROM numbers) AS n"), [{ t: 3, n: 500 }], "the refused calls changed nothing");
});

test("names: 1 to 64 letters, digits, _ and -, refused with 100; not open is 101", () => {
  for (const bad of ["", "a b", "../x", "a/b", "a.db", "å", "x".repeat(65), "C:\\x", ":memory:"]) {
    assert.equal([code(db.open(bad)), code(db.exec(bad, "SELECT 1")[1]), code(db.query(bad, "SELECT 1")[1]), code(db.close(bad)), code(db.remove(bad))], [100, 100, 100, 100, 100], JSON.stringify(bad));
  }
  assert.equal([code(db.exec("test-db-closed", "SELECT 1")[1]), code(db.query("test-db-closed", "SELECT 1")[1])], [101, 101]);
  assert.noError(db.close("test-db-closed"), "close of a database that is not open");
  assert.equal(code(db.remove("test-db-closed")), 106, "remove of a database that does not exist");
  assert.equal(mine().map((d) => d.name), [A], "none of these made a file");
});

test("a script cannot reach other files or change how the file is kept: 23", () => {
  /** @type {string[]} */
  const refused = [
    "ATTACH DATABASE 'other.db' AS other",
    "ATTACH DATABASE ':memory:' AS other",
    "ATTACH DATABASE ('oth' || 'er.db') AS other",
    "VACUUM INTO 'test-db-copy.db'",
    "PRAGMA journal_mode = WAL",
    "PRAGMA max_page_count = 1000000",
    "PRAGMA busy_timeout = 60000",
    "PRAGMA temp_store = MEMORY",
    "PRAGMA cache_size = 100000",
    "PRAGMA locking_mode = EXCLUSIVE",
    "PRAGMA writable_schema = ON",
  ];
  for (const sql of refused) assert.equal([sql, code(db.exec(A, sql)[1])], [sql, 23]);
  assert.isError(db.query(A, "SELECT load_extension('x')")[1], "loading code is switched off");
  assert.equal(code(db.query(A, "SELECT * FROM pragma_journal_mode('WAL')")[1]) !== null, true, "also not as a table function");
  assert.equal(rows("PRAGMA journal_mode"), [{ journal_mode: "delete" }], "the journal mode is as it was");
  assert.equal(rows("PRAGMA max_page_count")[0].max_page_count, (16 * 1024 * 1024) / Number(rows("PRAGMA page_size")[0].page_size), "the size limit is as it was: 16 MB");
});

test("what a script may do: schema PRAGMAs, user_version, foreign keys, VACUUM", () => {
  const columns = rows("PRAGMA table_info(things)");
  assert.equal(columns.map((c) => c.name), ["id", "name", "amount", "data"]);
  run("PRAGMA user_version = 7");
  assert.equal(rows("PRAGMA user_version"), [{ user_version: 7 }]);
  run("PRAGMA foreign_keys = ON");
  assert.equal(rows("PRAGMA foreign_keys"), [{ foreign_keys: 1 }]);
  assert.equal(rows("PRAGMA integrity_check"), [{ integrity_check: "ok" }]);
  run("CREATE INDEX things_amount ON things (amount)");
  run("CREATE TEMP TABLE scratch (x)");
  run("INSERT INTO scratch VALUES (1)");
  run("VACUUM");
  assert.equal(rows("SELECT COUNT(*) AS n FROM numbers"), [{ n: 500 }], "everything is there after VACUUM");
});

test("limits of a result: 10,000 rows and 4 MB, refused with 104", () => {
  const series = "WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < ?) ";
  const full = rows(series + "SELECT i FROM s", [10000]);
  assert.equal([full.length, full[9999].i], [10000, 10000], "10,000 rows are fine");
  const [none, tooMany] = db.query(A, series + "SELECT i FROM s", [10001]);
  assert.equal([none, code(tooMany)], [null, 104], "10,001 rows");
  const big = rows(series + "SELECT zeroblob(1000000) AS b FROM s", [3]);
  assert.equal(big.map((r) => /** @type {Uint8Array} */ (r.b).length), [1000000, 1000000, 1000000], "3 MB are fine");
  assert.equal(code(db.query(A, series + "SELECT zeroblob(1000000) AS b FROM s", [5])[1]), 104, "5 MB");
  assert.equal(run(series + "SELECT zeroblob(1000000) AS b FROM s", [5]).changes, 0, "exec does not collect the rows, so it has no such limit");
});

test("limits of a value and of the SQL text: refused with 18", () => {
  assert.equal(code(db.query(A, "SELECT zeroblob(5000000) AS b")[1]), 18, "a value of 5 MB made by SQL");
  assert.equal(code(db.exec(A, "INSERT INTO things (name) VALUES (?)", ["x".repeat(4 * 1024 * 1024 + 1)])[1]), 18, "a text of more than 4 MB");
  assert.equal(code(db.exec(A, "INSERT INTO things (name, data) VALUES ('blob', ?)", [new Uint8Array(4 * 1024 * 1024 + 1)])[1]), 18, "bytes of more than 4 MB");
  assert.equal(code(db.query(A, "SELECT '" + "x".repeat(100000) + "' AS t")[1]), 18, "SQL of more than 100,000 bytes");
  const text = "y".repeat(90000);
  assert.equal(rows("SELECT length('" + text + "') AS n"), [{ n: 90000 }], "SQL of 90,000 bytes is fine");
  assert.equal(rows("SELECT COUNT(*) AS n FROM things"), [{ n: 3 }], "nothing was stored by the refused calls");
});

test("4 databases open per script (102), 8 on the camera (103)", () => {
  const others = assert.value(db.list(), "list").length - 1;
  /** @type {string[]} */
  const made = [];
  let err = null;
  // A is open. Three more can be, the fourth is refused.
  for (let i = 1; i <= 4 && !err; i++) {
    err = db.open("test-db-" + i);
    if (!err) made.push("test-db-" + i);
  }
  if (others + 1 + 3 <= 8) {
    assert.equal([made.length, code(err)], [3, 102], "the fifth open database");
  } else {
    log.info("the camera holds " + others + " other databases, so the limit of 8 came first");
  }
  // Closed databases still count for the camera: make them until 8 are there.
  for (const name of made) assert.noError(db.close(name), "close " + name);
  err = null;
  let n = 4;
  while (!err && n < 12) {
    const name = "test-db-" + ++n;
    err = db.open(name);
    if (!err) {
      made.push(name);
      assert.noError(db.close(name), "close " + name);
    }
  }
  const total = assert.value(db.list(), "list").length;
  assert.equal([total, code(err)], [8, 103], "the ninth database");
  assert.noError(db.open(made[0]), "a database that exists can still be opened when 8 are there");
  for (const name of made) assert.noError(db.remove(name), "remove " + name);
  assert.equal(mine().map((d) => d.name), [A]);
});

// Fills a database to its 16 MB, which is a lot of writing: only on a PC, to spare the flash.
if (!onPc) {
  log.info("skip the 16 MB check: only on a PC, to spare the flash");
} else {
  test("a database is full at 16 MB: refused with 13", () => {
    run("CREATE TABLE fill (b)");
    let err = null;
    let n = 0;
    while (!err && n < 20) {
      err = db.exec(A, "INSERT INTO fill VALUES (zeroblob(1000000))")[1];
      n++;
    }
    assert.ok(!!err && err.code === 13 && n >= 14 && n <= 17, "insert " + n + " of 1 MB is refused with 13, got " + JSON.stringify(err));
    run("DROP TABLE fill");
    run("VACUUM");
    assert.ok(mine()[0].size < 1024 * 1024, "small again after DROP TABLE and VACUUM: " + mine()[0].size);
  });
}

test("a wrong argument type throws a TypeError", () => {
  /** @type {[string, () => unknown][]} */
  const calls = [
    // @ts-expect-error
    ["open(42)", () => db.open(42)],
    // @ts-expect-error
    ["exec without SQL", () => db.exec(A)],
    // @ts-expect-error
    ["params that are no list", () => db.exec(A, "SELECT ?", "x")],
    // @ts-expect-error
    ["true as a value", () => db.exec(A, "SELECT ?", [true])],
    // @ts-expect-error
    ["an object as a value", () => db.query(A, "SELECT ?", [{}])],
    // @ts-expect-error
    ["undefined as a value", () => db.query(A, "SELECT ?", [undefined])],
    ["NaN as a value", () => db.query(A, "SELECT ?", [NaN])],
    // @ts-expect-error
    ["a Date as a value", () => db.query(A, "SELECT ?", [new Date()])],
  ];
  for (const [name, call] of calls) {
    let thrown = null;
    try {
      call();
    } catch (e) {
      thrown = e;
    }
    assert.ok(thrown instanceof TypeError, name + " must throw a TypeError");
  }
});

test("close, and remove deletes the database", () => {
  assert.noError(db.close(A), "close");
  assert.equal(code(db.query(A, "SELECT 1")[1]), 101, "closed");
  assert.noError(db.open(A), "open again");
  assert.equal(rows("SELECT COUNT(*) AS n FROM numbers"), [{ n: 500 }], "the data is there after close and open");
  assert.equal(rows("PRAGMA user_version"), [{ user_version: 7 }]);
  assert.noError(db.remove(A), "remove of an open database of this script closes it first");
  assert.equal(mine(), []);
  assert.noError(db.open(A), "open makes a new one");
  assert.equal(code(db.query(A, "SELECT * FROM numbers")[1]), 1, "which is empty");
  assert.noError(db.remove(A), "remove");
});

test("left for the next run: an open database with a transaction that is not committed", () => {
  assert.noError(db.open(LEFT), "open");
  assert.noError(db.exec(LEFT, "CREATE TABLE kept (n INTEGER)")[1], "create");
  assert.noError(db.exec(LEFT, "INSERT INTO kept VALUES (1)")[1], "the committed row");
  assert.noError(db.exec(LEFT, "BEGIN IMMEDIATE")[1], "begin");
  assert.noError(db.exec(LEFT, "INSERT INTO kept VALUES (2)")[1], "the row that is never committed");
  assert.equal(mine().map((d) => d.name), [LEFT], "only test-db-left stays");
});

if (summary().failed) throw new Error("db test failed");

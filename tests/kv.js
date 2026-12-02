// Test of the kv package: every function, the limits and the error cases.
// Run: node scripts/camrun.mjs tests/kv.js
// Every key of the test starts with "test.kv." and is removed at the end, except "test.kv.kept":
// it holds the number of runs of this test, which shows that the store survives a restart of the app.
import { test, assert, summary } from "std/test";

const P = "test.kv.";
/** @param {{ code: number } | null} err */
const code = (err) => (err ? err.code : null);

test("the kept counter survives runs and restarts", () => {
  const [before, err] = kv.get(P + "kept");
  assert.noError(err, "get of the kept counter");
  assert.ok(before === null || typeof before === "number", "the counter is a number or not there yet, got " + JSON.stringify(before));
  assert.noError(kv.set(P + "kept", (before || 0) + 1), "set of the kept counter");
  log.info("test.kv.kept was " + JSON.stringify(before) + " and is now " + JSON.stringify(kv.get(P + "kept")[0]) + " (it grows by one per run, also across restarts of the app)");
});

test("get of a missing key is [null, null]", () => {
  assert.equal(kv.get(P + "missing"), [null, null]);
});

// Every kind of JSON value comes back as it went in.
const values = { number: 42.5, text: 'hello åäö "quoted" \\ \n line', yes: true, no: false, nothing: null, list: [1, "two", [3], { four: 4 }], object: { a: 1, b: { c: [true, null] }, 'key with "quotes"': "}" }, empty: "", zero: 0 };
test("set and get of every kind of JSON value", () => {
  for (const [name, value] of Object.entries(values)) {
    assert.noError(kv.set(P + name, value), "set " + name);
    const [back, err] = kv.get(P + name);
    assert.noError(err, "get " + name);
    assert.equal(back, value, name);
  }
});

test("set replaces, and takes the same value again", () => {
  assert.noError(kv.set(P + "number", 1), "set replaces");
  assert.equal(kv.get(P + "number")[0], 1, "the new value");
  assert.noError(kv.set(P + "number", 1), "set of the same value");
  assert.equal(kv.get(P + "number")[0], 1, "still the value");
});

test("a key with quotes, a backslash and a line break", () => {
  const key = P + 'odd key "\\ åäö\n{}';
  assert.noError(kv.set(key, "x"), "set");
  assert.equal(kv.get(key)[0], "x", "get");
  assert.ok((kv.keys()[0] || []).includes(key), "keys has it");
  assert.noError(kv.remove(key), "remove of that key");
  assert.equal(kv.get(key)[0], null, "gone after remove");
});

test("keys: sorted, with ours in it", () => {
  const keys = assert.value(kv.keys(), "keys");
  const mine = keys.filter((k) => k.startsWith(P));
  assert.equal(mine.length, Object.keys(values).length + 1, "the values and the kept counter: " + JSON.stringify(mine));
  assert.equal(mine, [...mine].sort(), "sorted");
});

test("remove, and remove of a missing key", () => {
  assert.noError(kv.remove(P + "text"), "remove");
  assert.equal(kv.get(P + "text")[0], null, "gone after remove");
  assert.noError(kv.remove(P + "text"), "remove of a missing key is no error");
});

test("limits: keys of 1 to 128 bytes, values of 64 KB", () => {
  assert.equal([code(kv.set("", 1)), code(kv.get("")[1]), code(kv.remove(""))], [1, 1, 1], "an empty key is refused with 1");
  const longest = P + "k".repeat(128 - P.length);
  assert.noError(kv.set(longest, 1), "a key of 128 bytes is fine");
  assert.noError(kv.remove(longest), "remove of the key of 128 bytes");
  assert.equal(code(kv.set(longest + "k", 1)), 1, "a key of 129 bytes is refused with 1");
  assert.noError(kv.set(P + "big", "x".repeat(64 * 1024 - 2)), "a value of 64 KB is fine");
  assert.equal(code(kv.set(P + "big", "x".repeat(64 * 1024 - 1))), 2, "a value over 64 KB is refused with 2");
});

test("the store is full at 256 KB: refused with 4", () => {
  // 256 KB in all: the fourth or fifth value of 64 KB does not fit, whatever else is in the store.
  let err = null;
  let n = 0;
  while (!err && n < 6) err = kv.set(P + "fill." + n++, "y".repeat(64 * 1024 - 2));
  const stored = kv.get(P + "fill." + (n - 1))[0];
  for (let i = 0; i < n; i++) kv.remove(P + "fill." + i);
  kv.remove(P + "big");
  assert.ok(!!err && err.code === 4 && n <= 5, "value " + n + " is refused with 4, got " + JSON.stringify(err));
  assert.equal(stored, null, "the value that did not fit is not stored");
});

// 1,000 keys at most. Filling the store takes 2,000 writes of its file, so this check runs only
// on a PC (--dev, where the param stand-in answers with a "(fake)" camera), to spare the flash.
if (!(typeof param === "object" && String(param.get("root.Brand.ProdShortName")[0]).includes("(fake)"))) {
  log.info("skip the 1,000 keys check: only on a PC, to spare the flash");
} else {
  test("the store holds 1,000 keys: the 1,001st is refused with 3", () => {
    const keys = assert.value(kv.keys(), "keys");
    const room = 1000 - keys.length;
    let err = null;
    let n = 0;
    while (!err && n < room + 1) err = kv.set(P + "many." + n++, 0);
    const again = kv.set(P + "many.0", 1);
    for (let i = 0; i < n; i++) kv.remove(P + "many." + i);
    assert.ok(!!err && err.code === 3 && n === room + 1, "key " + n + " of " + (room + 1) + " is refused with 3, got " + JSON.stringify(err));
    assert.noError(again, "a key that exists can still be set when the store has 1,000 keys");
  });
}

test("what JSON cannot hold, and a wrong argument type, throw a TypeError", () => {
  /** @type {any} */
  const cycle = {};
  cycle.self = cycle;
  /** @type {[string, () => unknown][]} */
  const calls = [
    ["set of undefined", () => kv.set(P + "bad", undefined)],
    ["set of a function", () => kv.set(P + "bad", () => 1)],
    ["set of a cycle", () => kv.set(P + "bad", cycle)],
    ["set of a symbol", () => kv.set(P + "bad", Symbol("s"))],
    // @ts-expect-error
    ["get(42)", () => kv.get(42)],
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
  assert.equal(kv.get(P + "bad")[0], null, "nothing was stored by the refused calls");
});

test("cleaned up: everything but the kept counter", () => {
  for (const k of assert.value(kv.keys(), "keys")) if (k.startsWith(P) && k !== P + "kept") kv.remove(k);
  const left = assert.value(kv.keys(), "keys").filter((k) => k.startsWith(P));
  assert.equal(left, [P + "kept"]);
});

if (summary().failed) throw new Error("kv test failed");

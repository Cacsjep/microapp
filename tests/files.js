// Test of the files package: every function, the rule that scripts change files only in "data",
// the path rules and the limits. Run: node scripts/camrun.mjs tests/files.js
// Works in the folder data/test-files and removes it at the end.
import { test, assert, summary } from "std/test";

/** @param {{ code: number } | null} err */
const code = (err) => (err ? err.code : null);
/** How many files a folder lists, -1 when the list fails. @param {string} folder */
const count = (folder) => (files.list(folder)[0] || { length: -1 }).length;
const dir = "data/test-files";
const a = dir + "/a.txt";
const b = dir + "/sub/b.txt";

// list: everything, with this script in it (camrun saves it before it runs it).
const [all, allErr] = files.list("");
const before = all ? all.length : 0;
test("list of everything", () => {
  assert.noError(allErr, 'list("")');
  log.info(all.length + " files");
  assert.ok(all.length > 0 && all.every((e) => typeof e.path === "string" && e.size >= 0 && e.modified > 0), 'list("") has files with a path, a size and a time');
  // @ts-expect-error The typing asks for the folder.
  assert.equal((files.list()[0] || []).length, all.length, "list() without a folder lists the same");
  assert.ok(Object.isFrozen(all[0]), "entries are frozen");
});

test("a script reads every file, but changes files only in data", () => {
  const script = (all || []).find((e) => e.path.endsWith(".js") && !e.path.includes("/"));
  assert.ok(script, "a script outside data to read");
  const text = assert.value(files.read(script.path), "read a script outside data");
  log.info(script.path + ", " + text.length + " characters");
  assert.ok(typeof text === "string" && text.length > 0, "the script has text");
  // ... but not change or remove one. Tried on a name that no file has, so nothing is lost if the rule fails.
  const outside = "test-files-outside.txt";
  assert.equal(code(files.write(outside, "x")), 4, "write outside data is refused with 4");
  assert.equal(code(files.append(outside, "x")), 4, "append outside data is refused with 4");
  assert.equal(code(files.remove(outside)), 4, "remove outside data is refused with 4");
  assert.equal(code(files.writeBytes(outside, new Uint8Array(1))), 4, "writeBytes outside data is refused with 4");
  assert.equal(code(files.read(outside)[1]), 2, "nothing was written outside data: read fails with 2");
  assert.equal(count(""), before, "nothing was written outside data: as many files as before");
});

test("paths that are refused", () => {
  for (const path of ["notes.txt", "data", "database/x.txt", "Data/x.txt", "other/data/x.txt", "/data/x.txt", ""]) {
    assert.equal(code(files.write(path, "x")), 4, "write to " + JSON.stringify(path) + " is refused with 4");
  }
  // Inside data, but with a path that is not allowed: code 1.
  for (const path of ["data/../main.js", "data/./x.txt", "data//x.txt", "data/.hidden", "data/x.", "data/a\\b.txt", "data/a:b.txt", "data/1/2/3/4/5/6.txt", "data/" + "n".repeat(81)]) {
    assert.equal(code(files.write(path, "x")), 1, "write to " + JSON.stringify(path.slice(0, 24)) + " is refused with 1");
  }
  for (const path of ["../etc/passwd", "/etc/passwd", "data/../../x", "a//b"]) {
    assert.equal(code(files.read(path)[1]), 1, "read of " + JSON.stringify(path) + " is refused with 1");
  }
});

test("the shipped libraries are not part of the user's files", () => {
  assert.equal(code(files.read("std/test.js")[1]), 1, "read of std/test.js is refused with 1");
  assert.equal(code(files.list("std")[1]), 1, "list of std is refused with 1");
  assert.equal(code(files.write("std/x.js", "x")), 4, "write to std is refused with 4");
  assert.ok(!!all && !all.some((e) => e.path.startsWith("std/")), "no entry of std is listed");
});

test("the round trip in data: write, append, read", () => {
  assert.equal(code(files.read(a)[1]), 2, "read of a missing file fails with 2");
  assert.equal(code(files.remove(a)), 2, "remove of a missing file fails with 2");
  assert.noError(files.write(a, "one\n"), "write");
  assert.noError(files.append(a, "two åäö\n"), "append");
  assert.noError(files.append(b, "b"), "append creates a file and its folder");
  assert.equal(assert.value(files.read(a), "read"), "one\ntwo åäö\n", "read");
  assert.noError(files.write(a, "new"), "write replaces");
  assert.equal(files.read(a)[0], "new", "the new text");
  assert.equal(code(files.read(dir + "/sub")[1]), 2, "a folder is not a file: read fails with 2");
  assert.equal(code(files.write(dir + "/sub", "x")), 1, "a folder is not a file: write fails with 1");
  assert.equal(code(files.remove(dir + "/sub")), 1, "a folder cannot be removed: fails with 1");
  assert.equal(files.read(b)[0], "b", "the file in the folder is still there");
});

test("list of a folder", () => {
  const list = assert.value(files.list(dir), "list of a folder");
  assert.equal(list.map((e) => [e.path, e.size]), [[a, 3], [b, 1]], "both files with their sizes");
  assert.ok(Math.abs(list[0].modified - Date.now()) < 5 * 60 * 1000, "modified is the current time");
  assert.equal(count(dir + "/"), 2, "list with a slash at the end");
  assert.equal(count("data/no-such-folder"), 0, "list of a folder that does not exist is empty");
  assert.equal(count(""), before + 2, "list of everything has two more");
});

test("bytes: every value from 0 to 255, which is not text", () => {
  const bytes = new Uint8Array(1024);
  for (let i = 0; i < bytes.length; i++) bytes[i] = i % 256;
  const path = dir + "/bytes.bin";
  assert.noError(files.writeBytes(path, bytes), "writeBytes");
  const back = assert.value(files.readBytes(path), "readBytes");
  assert.ok(back instanceof Uint8Array && back.length === bytes.length && back.every((v, i) => v === bytes[i]), "readBytes gives a Uint8Array with the same bytes");
  // A part of a larger buffer is written as that part only.
  assert.noError(files.writeBytes(path, bytes.subarray(10, 20)), "writeBytes of a part of a buffer");
  assert.equal((files.readBytes(path)[0] || []).join(), "10,11,12,13,14,15,16,17,18,19", "only that part is written");
  assert.noError(files.writeBytes(path, new Uint8Array(0)), "writeBytes of no bytes");
  assert.equal((files.readBytes(path)[0] || [1]).length, 0, "the file is empty");
  assert.equal((files.readBytes(a)[0] || []).join(), "110,101,119", "readBytes of a text file");
  assert.equal(code(files.readBytes(dir + "/missing.bin")[1]), 2, "readBytes of a missing file fails with 2");
  assert.noError(files.remove(path), "remove of the bytes file");
});

// A picture round trip: a snapshot from the camera into a file and back.
if (typeof vapix !== "object") {
  log.info("skip the picture round trip: this device has no vapix package");
} else {
  test("a picture round trip: a snapshot into a file and back", () => {
    const res = assert.value(vapix.getBytes("/axis-cgi/jpg/image.cgi?resolution=640x360"), "vapix.getBytes of a snapshot");
    log.info("snapshot: " + res.status + " " + res.contentType + ", " + res.bytes.length + " bytes");
    assert.ok(res.status === 200 && res.bytes instanceof Uint8Array && res.bytes.length > 100, "vapix.getBytes of a snapshot");
    const jpg = res.bytes;
    const path = dir + "/snapshot.jpg";
    assert.ok(jpg[0] === 0xff && jpg[1] === 0xd8, "the snapshot starts with the JPEG magic FF D8");
    assert.noError(files.writeBytes(path, jpg), "writeBytes of the snapshot");
    const back = assert.value(files.readBytes(path), "readBytes of the snapshot");
    /** @param {Uint8Array} list */
    const first = (list) => Array.from(list.subarray(0, 16), (v) => v.toString(16).padStart(2, "0")).join(" ");
    assert.equal(back.length, jpg.length, "readBytes gives the same length");
    assert.equal(first(back), first(jpg), "the first bytes are the same");
    assert.ok(back.every((v, i) => v === jpg[i]), "every byte is the same");
    const entry = (files.list(dir)[0] || []).find((e) => e.path === path);
    assert.equal(entry && entry.size, jpg.length, "the file is listed with the size of the snapshot");
    assert.noError(files.remove(path), "remove of the snapshot");
  });
}

test("limits: 4 MB per file", () => {
  const big = "x".repeat(4 * 1024 * 1024);
  const path = dir + "/big.txt";
  assert.noError(files.write(path, big), "a text of 4 MB is fine");
  assert.equal(code(files.append(path, "y")), 3, "an append beyond 4 MB is refused with 3");
  assert.equal(code(files.write(path, big + "y")), 3, "a text over 4 MB is refused with 3");
  assert.equal(code(files.writeBytes(path, new Uint8Array(4 * 1024 * 1024 + 1))), 3, "bytes over 4 MB are refused with 3");
  const entry = (files.list(dir)[0] || []).find((e) => e.path === path);
  assert.equal(entry && entry.size, 4 * 1024 * 1024, "the file still has 4 MB");
  assert.noError(files.remove(path), "remove of the large file");
});

test("a wrong argument type throws a TypeError", () => {
  const detached = new Uint8Array([1, 2, 3]);
  /** @type {any} */ (detached.buffer).transfer(); // not in the es2023 typings
  /** @type {[string, () => unknown][]} */
  const calls = [
    // @ts-expect-error
    ["read(42)", () => files.read(42)],
    // @ts-expect-error
    ["write(path, 42)", () => files.write(a, 42)],
    // @ts-expect-error
    ["list(42)", () => files.list(42)],
    // @ts-expect-error
    ['writeBytes(path, "text")', () => files.writeBytes(a, "text")],
    // @ts-expect-error
    ["writeBytes(path, [1, 2])", () => files.writeBytes(a, [1, 2])],
    // A detached array has no bytes any more: it must not be written as an empty file.
    ["writeBytes(path, a detached array)", () => files.writeBytes(dir + "/detached.bin", detached)],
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
  assert.equal(code(files.read(dir + "/detached.bin")[1]), 2, "nothing was written for the detached array");
});

test("clean up: nothing is left behind", () => {
  // Also what a failed test above may have left.
  for (const name of ["/bytes.bin", "/snapshot.jpg", "/big.txt", "/detached.bin"]) files.remove(dir + name);
  assert.noError(files.remove(a), "remove");
  assert.equal(code(files.remove(a)), 2, "remove again fails with 2");
  assert.noError(files.remove(b), "remove in a folder");
  assert.equal(count(dir), 0, "the test folder is empty");
  assert.equal(count(""), before, "as many files as before");
});

if (summary().failed) throw new Error("files test failed");

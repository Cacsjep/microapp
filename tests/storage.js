// Test of the storage package: every function, on every storage the camera has.
// Works with and without an SD card or network share: a storage that is not available must
// answer every file call with an error, an available one runs the whole file round trip.
// Leaves no files behind. Run: node scripts/camrun.mjs tests/storage.js
import { test, assert, summary } from "std/test";

/** @param {{ code: number } | null} err */
const code = (err) => (err ? err.code : null);
/**
 * A call that must throw a TypeError.
 * @param {string} what
 * @param {() => unknown} call
 */
function typeError(what, call) {
  let thrown = null;
  try {
    call();
  } catch (e) {
    thrown = e;
  }
  assert.ok(thrown instanceof TypeError, what + " must throw a TypeError");
}

const [disks, disksErr] = storage.disks();
test("disks()", () => {
  assert.noError(disksErr, "disks");
  assert.ok(Array.isArray(disks), "a list");
});

test("a storage that does not exist fails with 100", () => {
  assert.equal(code(storage.write("NO_SUCH", "a.txt", "x")), 100, "write to unknown storage");
  assert.equal(code(storage.free("NO_SUCH")[1]), 100, "free of unknown storage");
});

test("a wrong argument type throws a TypeError", () => {
  // @ts-expect-error
  typeError('read("SD_DISK", 5)', () => storage.read("SD_DISK", 5));
});

if (disks && disks.length === 0) log.warn("this camera lists no storage at all");
const dir = "microservices-test";
for (const d of disks || []) {
  log.info("--- " + d.id + ": available " + d.available + ", writable " + d.writable + ", full " + d.full);
  if (!d.available) {
    // No card, no share: every call reports it, nothing throws.
    test(d.id + ": all calls fail with 101 on a storage that is not available", () => {
      const e1 = storage.write(d.id, dir + "/a.txt", "x");
      const e2 = storage.append(d.id, dir + "/a.txt", "x");
      const [, e3] = storage.read(d.id, dir + "/a.txt");
      const [, e4] = storage.files(d.id);
      const e5 = storage.remove(d.id, dir + "/a.txt");
      const [, e6] = storage.free(d.id);
      assert.equal([e1, e2, e3, e4, e5, e6].map(code), [101, 101, 101, 101, 101, 101], "write, append, read, files, remove, free");
    });
    continue;
  }

  /** @type {number} How many files the storage had before the test. */
  let before = -1;
  test(d.id + ": free and files", () => {
    const bytes = assert.value(storage.free(d.id), "free");
    assert.ok(bytes >= 0, "free bytes");
    const list = assert.value(storage.files(d.id), "files");
    before = list.length;
    log.info(d.id + ": " + Math.round(bytes / 1048576) + " MB free, " + list.length + " files");
  });

  test(d.id + ": names that must be refused, readable or not", () => {
    for (const bad of ["", "/etc/passwd", "../x.txt", "a/../../x.txt", "a//b.txt", "./a.txt", "a\\b.txt", "x".repeat(256)]) {
      assert.equal(code(storage.read(d.id, bad)[1]), 104, "read refuses " + JSON.stringify(bad.slice(0, 20)));
    }
    assert.equal(code(storage.write(d.id, "../x.txt", "x")), 104, "write refuses ../x.txt");
    assert.equal(code(storage.remove(d.id, "/etc/passwd")), 104, "remove refuses /etc/passwd");
    assert.equal(code(storage.read(d.id, dir + "/missing.txt")[1]), 106, "read of a missing file fails with 106");
  });

  if (!d.writable || d.full) {
    test(d.id + ": write fails on a read-only or full storage", () => {
      const e = storage.write(d.id, dir + "/a.txt", "x");
      assert.ok(e !== null && (e.code === 102 || e.code === 103), "102 or 103, got " + JSON.stringify(e));
    });
    continue;
  }

  const a = dir + "/a.txt";
  const b = dir + "/sub/b.txt";
  const c = dir + "/bytes.bin";
  test(d.id + ": write, append, read", () => {
    assert.noError(storage.write(d.id, a, "one\n"), "write");
    assert.noError(storage.append(d.id, a, "two åäö\n"), "append");
    assert.noError(storage.append(d.id, b, "b"), "append creates a file and its folder");
    assert.equal(assert.value(storage.read(d.id, a), "read"), "one\ntwo åäö\n", "read");
    assert.noError(storage.write(d.id, a, "new"), "write replaces");
    assert.equal(storage.read(d.id, a)[0], "new", "the new text");
    assert.equal(code(storage.read(d.id, dir + "/sub")[1]), 104, "a folder is not a file");
    assert.equal(code(storage.write(d.id, a + "/c.txt", "x")), 104, "a file is not a folder");
    assert.equal(code(storage.write(d.id, a, "x".repeat(4 * 1024 * 1024 + 1))), 105, "text over 4 MB is refused with 105");
  });

  test(d.id + ": bytes, every value from 0 to 255, which is not text", () => {
    const bytes = new Uint8Array(1024);
    for (let i = 0; i < bytes.length; i++) bytes[i] = i % 256;
    assert.noError(storage.writeBytes(d.id, c, bytes), "writeBytes");
    const back = assert.value(storage.readBytes(d.id, c), "readBytes");
    assert.ok(back instanceof Uint8Array && back.length === bytes.length && back.every((v, i) => v === bytes[i]), "readBytes gives a Uint8Array with the same bytes");
    assert.noError(storage.writeBytes(d.id, c, bytes.subarray(10, 14)), "writeBytes of a part of a buffer");
    assert.equal((storage.readBytes(d.id, c)[0] || []).join(), "10,11,12,13", "only that part is written");
    assert.equal((storage.readBytes(d.id, a)[0] || []).join(), "110,101,119", "readBytes of a text file");
    assert.equal(code(storage.readBytes(d.id, dir + "/missing.bin")[1]), 106, "readBytes of a missing file fails with 106");
    assert.equal(code(storage.writeBytes(d.id, c, new Uint8Array(4 * 1024 * 1024 + 1))), 105, "bytes over 4 MB are refused with 105");
    // @ts-expect-error
    typeError("writeBytes with text", () => storage.writeBytes(d.id, c, "text"));
  });

  // A picture round trip, when the device has vapix: snapshot to the storage and back.
  if (typeof vapix === "object") {
    test(d.id + ": a picture round trip", () => {
      const res = assert.value(vapix.getBytes("/axis-cgi/jpg/image.cgi?resolution=640x360"), "snapshot for the picture round trip");
      assert.equal(res.status, 200, "status of the snapshot");
      const jpg = res.bytes;
      log.info("snapshot: " + jpg.length + " bytes");
      assert.noError(storage.writeBytes(d.id, c, jpg), "writeBytes of a snapshot");
      const pic = assert.value(storage.readBytes(d.id, c), "readBytes of the snapshot");
      assert.ok(pic.length === jpg.length && pic[0] === 0xff && pic[1] === 0xd8 && pic.every((v, i) => v === jpg[i]), "readBytes gives the snapshot back");
    });
  }

  test(d.id + ": files lists both with sizes, remove leaves nothing behind", () => {
    assert.noError(storage.remove(d.id, c), "remove of the bytes file");
    const mine = assert.value(storage.files(d.id), "files").filter((f) => f.name.startsWith(dir + "/"));
    assert.equal(mine.map((f) => [f.name, f.size]), [[a, 3], [b, 1]], "files lists both with sizes");
    assert.noError(storage.remove(d.id, a), "remove");
    assert.equal(code(storage.remove(d.id, a)), 106, "remove again fails with 106");
    assert.noError(storage.remove(d.id, b), "remove in a folder");
    assert.equal(assert.value(storage.files(d.id), "files").length, before, "nothing left behind");
  });
}

if (summary().failed) throw new Error("storage test failed");

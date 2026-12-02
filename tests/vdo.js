// Test of the vdo package: every function, on every channel the camera has.
// Takes about 25 seconds (snapshots are a second apart). Files: a script cannot delete from "my files", so the test writes one
// picture there, always under the same name (data/vdo-test/snapshot.jpg), and says so at the end.
// What it saves on a storage it removes again. Run: node scripts/camrun.mjs tests/vdo.js
import { test, assert, summary } from "std/test";

/**
 * The result of a call and how long it took in milliseconds.
 * @template T
 * @param {() => T} call
 * @returns {[T, number]}
 */
function timed(call) {
  const start = Date.now();
  const result = call();
  return [result, Date.now() - start];
}
/** @param {[unknown, { code: number } | null]} pair */
const code = (pair) => (pair[1] ? pair[1].code : null);
/** @param {number} time */
const near = (time) => Math.abs(time - Date.now()) < 60000;
const mine = "data/vdo-test/snapshot.jpg";

const [[channels, err], listMs] = timed(() => vdo.channels());
test("channels() (" + listMs + " ms)", () => {
  assert.noError(err, "channels");
  log.info(channels.length + " channels");
  assert.ok(Array.isArray(channels) && channels.length > 0, "a list with a channel");
  for (const c of channels) {
    log.info("--- channel " + c.id + " " + JSON.stringify(c.name) + ": " + c.width + " x " + c.height + ", " + c.framerate + " fps, rotation " + c.rotation + ", sizes: " + c.resolutions.map((r) => r.width + "x" + r.height).join(" "));
    assert.ok(c.resolutions.length > 0 && c.resolutions[0].width === c.width && c.resolutions[0].height === c.height, "channel " + c.id + " has sizes, largest first");
  }
});

if (channels && channels.length > 0) {
  const ch = channels.find((c) => c.id === 1) || channels[0];
  // A middle size for the snapshots: the one closest to 1280 x 720.
  const size = ch.resolutions.slice().sort((a, b) => Math.abs(a.width * a.height - 921600) - Math.abs(b.width * b.height - 921600))[0];
  const small = ch.resolutions[ch.resolutions.length - 1];

  test("wrong argument types throw a TypeError", () => {
    /** @type {[string, () => unknown][]} */
    const calls = [
      // @ts-expect-error
      ["snapshot(id, width, height, 5)", () => vdo.snapshot(ch.id, size.width, size.height, 5)],
      // @ts-expect-error
      ['frame("1")', () => vdo.frame("1")],
      // @ts-expect-error
      ["grid(id, 8)", () => vdo.grid(ch.id, 8)],
      // @ts-expect-error
      ['snapshotTo(1, id, 0, 0, "a.jpg")', () => vdo.snapshotTo(1, ch.id, 0, 0, "a.jpg")],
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

  test("arguments that are refused without the camera being asked for a picture", () => {
    for (const bad of ["", "../x.jpg", "/etc/x.jpg", ".hidden.jpg", "a\\b.jpg", "a//b.jpg", "x".repeat(201) + ".jpg"]) {
      assert.equal(code(vdo.snapshot(ch.id, size.width, size.height, bad)), 102, "snapshot refuses the name " + JSON.stringify(bad.slice(0, 20)) + " with 102");
    }
    assert.equal(code(vdo.snapshot(ch.id, 640, 0, mine)), 101, "width without height fails with 101");
    assert.equal(code(vdo.snapshot(ch.id, 10000, 10000, mine)), 101, "a huge size fails with 101");
    assert.equal(code(vdo.snapshot(ch.id, -640, 360, mine)), 101, "a size of -640 x 360 fails with 101");
    assert.equal(code(vdo.grid(ch.id, 0, 4)), 101, "a grid of 0 columns fails with 101");
    assert.equal(code(vdo.grid(ch.id, 4, 33)), 101, "a grid of 33 rows fails with 101");
    assert.equal(code(vdo.grid(ch.id, 2.5, 4)), 101, "a grid of 2.5 columns fails with 101");
  });

  test("a channel that does not exist", () => {
    assert.isError(vdo.snapshot(9999, 0, 0, mine)[1], "snapshot of channel 9999");
    assert.isError(vdo.frame(9999)[1], "frame of channel 9999");
    assert.isError(vdo.grid(9999, 4, 4)[1], "grid of channel 9999");
    assert.isError(vdo.frame(-1)[1], "frame of channel -1");
  });

  // Snapshots into my files. A pause before each timed one, so the time is the snapshot's own.
  test("snapshots into my files, in several sizes", () => {
    sleep(1100);
    const [[pic, picErr], picMs] = timed(() => vdo.snapshot(ch.id, size.width, size.height, mine));
    assert.noError(picErr, "snapshot " + size.width + " x " + size.height);
    log.info("snapshot " + size.width + " x " + size.height + " (" + picMs + " ms): " + JSON.stringify(pic));
    assert.ok(pic.name === mine && pic.size > 1000 && pic.width === size.width && pic.height === size.height && pic.type === "jpeg" && near(pic.time), "name, size, type and time of the snapshot");
    const [[auto, autoErr], autoMs] = timed(() => vdo.snapshot(ch.id, 0, 0, mine));
    assert.ok(autoMs >= 900 && autoMs < 1500, "the second snapshot waited for its second, took " + autoMs + " ms");
    assert.noError(autoErr, "snapshot in the size the camera chooses");
    log.info("snapshot in the size the camera chooses (" + autoMs + " ms): " + JSON.stringify(auto));
    assert.ok(auto.width > 0 && auto.height > 0 && auto.size > 1000, "the camera chose a size");
    sleep(1100);
    const [[big, bigErr], bigMs] = timed(() => vdo.snapshot(ch.id, ch.width, ch.height, mine));
    assert.noError(bigErr, "snapshot in the largest size");
    log.info("snapshot in the largest size (" + bigMs + " ms): " + JSON.stringify(big));
    assert.ok(big.width === ch.width && big.height === ch.height, "the largest size");
    sleep(1100);
    const [[tiny, tinyErr], tinyMs] = timed(() => vdo.snapshot(ch.id, small.width, small.height, mine));
    assert.noError(tinyErr, "snapshot in the smallest size");
    log.info("snapshot in the smallest size (" + tinyMs + " ms): " + JSON.stringify(tiny));
    assert.ok(tiny.width === small.width && tiny.height === small.height && tiny.size <= big.size, "the smallest size, and a smaller file");
    // A size that is not in the list: the camera decides what to do with it, and the answer is true either way.
    const [odd, oddErr] = vdo.snapshot(ch.id, 1000, 700, mine);
    log.info("snapshot 1000 x 700, not a listed size: " + (oddErr ? JSON.stringify(oddErr) : odd.width + " x " + odd.height));
    assert.ok(oddErr !== null || (odd.width > 0 && odd.size > 1000), "snapshot 1000 x 700, not a listed size, gives a picture or an error");
    for (const c of channels) {
      if (c.id === ch.id) continue;
      const other = assert.value(vdo.snapshot(c.id, 0, 0, mine), "snapshot of channel " + c.id);
      assert.ok(other.size > 1000, "snapshot of channel " + c.id + " has a picture");
    }
  });

  // Facts and brightness. The first call opens the small stream.
  const [[first, firstErr], firstMs] = timed(() => vdo.frame(ch.id));
  test("frame, first call (" + firstMs + " ms)", () => {
    assert.noError(firstErr, "frame");
    log.info("frame: " + JSON.stringify(first));
    assert.ok(first.type === "yuv" && first.width > 0 && first.height > 0 && first.size >= first.width * first.height && first.brightness >= 0 && first.brightness <= 255 && near(first.time), "type, size, brightness and time of the frame");
  });
  if (first !== null) {
    let last = first;
    test("frames in a row are new pictures", () => {
      const [[second, secondErr], secondMs] = timed(() => vdo.frame(ch.id));
      assert.noError(secondErr, "frame, second call");
      assert.ok(second.sequence > first.sequence && second.time >= first.time, "frame, second call is a later picture (" + secondMs + " ms), got " + JSON.stringify(second));
      last = second;
      let rising = true;
      let oldest = 0;
      const start = Date.now();
      for (let i = 0; i < 10; i++) {
        const [f, e] = vdo.frame(ch.id);
        if (e || f.sequence <= last.sequence) rising = false;
        if (!e) {
          last = f;
          oldest = Math.max(oldest, Date.now() - f.time);
        }
      }
      log.info("10 frames in a row: " + Math.round((Date.now() - start) / 10) + " ms each, at most " + oldest + " ms old");
      assert.ok(rising, "10 frames in a row, each a new picture, last " + JSON.stringify(last));
      assert.ok(last.width <= 640 && last.width * ch.height === last.height * ch.width, "the small picture is small, got " + last.width + " x " + last.height);
    });

    test("grid", () => {
      const [[cells, cellsErr], cellsMs] = timed(() => vdo.grid(ch.id, 8, 6));
      assert.noError(cellsErr, "grid 8 x 6");
      log.info("grid 8 x 6 (" + cellsMs + " ms): " + cells.join(" "));
      assert.ok(cells.length === 48 && cells.every((v) => Number.isInteger(v) && v >= 0 && v <= 255), "grid 8 x 6: 48 values from 0 to 255");
      const average = cells.reduce((a, b) => a + b, 0) / cells.length;
      assert.ok(Math.abs(average - last.brightness) < 12, "the grid average is close to the brightness: average " + Math.round(average) + ", brightness " + last.brightness);
      const [one] = vdo.grid(ch.id, 1, 1);
      assert.ok(one !== null && one.length === 1 && Math.abs(one[0] - last.brightness) < 12, "grid 1 x 1, got " + JSON.stringify(one));
      const [many] = vdo.grid(ch.id, 32, 32);
      assert.ok(many !== null && many.length === 1024, "grid 32 x 32");
    });

    test("the small stream: fresh after a pause, open during a snapshot, closes and opens again", () => {
      // After a pause the call returns the newest picture, not one that waited.
      sleep(1500);
      const [fresh] = vdo.frame(ch.id);
      assert.ok(fresh !== null && Date.now() - fresh.time < 400, "after a pause of 1.5 s the picture is fresh, got " + (fresh && Date.now() - fresh.time + " ms old"));
      // A snapshot while the small stream is open.
      const both = assert.value(vdo.snapshot(ch.id, size.width, size.height, mine), "snapshot while the small stream is open");
      assert.ok(both.size > 1000, "snapshot while the small stream is open has a picture");
      // The small stream closes after 5 seconds without a call and opens again with the next one.
      sleep(6500);
      const [[again, againErr], againMs] = timed(() => vdo.frame(ch.id));
      assert.noError(againErr, "frame after the stream closed itself");
      log.info("frame after the stream closed itself: " + againMs + " ms");
      assert.ok(again.brightness >= 0, "frame after the stream closed itself has a brightness");
    });
  }

  // Snapshots onto a storage.
  test("snapshotTo an unknown storage fails with 105", () => {
    assert.equal(code(vdo.snapshotTo("NO_SUCH", ch.id, 0, 0, "a.jpg")), 105);
  });
  if (typeof storage === "undefined") {
    log.info("this device has no storage package, snapshotTo is not tested further");
  } else {
    const [disks] = storage.disks();
    for (const d of disks || []) {
      const name = "data/vdo-test/snapshot.jpg";
      if (!d.available || !d.writable || d.full) {
        test("snapshotTo " + d.id + ", which cannot be written, fails with 105", () => {
          assert.equal(code(vdo.snapshotTo(d.id, ch.id, size.width, size.height, name)), 105);
        });
        continue;
      }
      test("snapshotTo " + d.id, () => {
        const saved = assert.value(vdo.snapshotTo(d.id, ch.id, size.width, size.height, name), "snapshotTo " + d.id);
        assert.ok(saved.size > 1000 && saved.width === size.width, "a picture in the size asked, got " + JSON.stringify(saved));
        const file = (storage.files(d.id)[0] || []).find((f) => f.name === name);
        assert.equal(file && file.size, saved.size, "the file is on " + d.id + " with that size");
        assert.equal(code(vdo.snapshotTo(d.id, ch.id, small.width, small.height, "../x.jpg")), 102, "snapshotTo refuses ../x.jpg with 102");
        assert.noError(storage.remove(d.id, name), "removed from " + d.id);
      });
    }
  }

  log.info("left in my files: " + mine + " (the last snapshot, " + size.width + " x " + size.height + ")");
}

if (summary().failed) throw new Error("vdo test failed");

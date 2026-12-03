// Exercises every function of the overlay package and logs the results.
// While it waits (about 6 seconds) the overlays are in the video: fetch a snapshot then.
// Run: node scripts/camrun.mjs tests/overlay.js
import { test, assert, summary } from "std/test";

/**
 * Logs the result of a call that has no value, as the test always did, and hands it on.
 * @param {string} what
 * @param {overlay.Error | null} err
 */
function said(what, err) {
  log.info(what, err);
  return err;
}

// A label near the top left corner.
const [a, addErr] = overlay.add(0.05, 0.08, 640, 160);
log.info("add", a, addErr);
// A second overlay: a crossed box, first in the middle, then moved to the bottom right.
const [b, addErr2] = a === null ? [null, addErr] : overlay.add(0.45, 0.45, 200, 200);
log.info("add second", b, addErr2);

if (a === null || b === null) {
  test("add", () => {
    assert.noError(addErr, "add");
    assert.noError(addErr2, "add second");
  });
} else {
  test("a label: add, rect, text, line, show", () => {
    assert.noError(said("rect fill", overlay.rect(a, 0, 0, 640, 160, "#000000a0", 0)), "rect fill");
    assert.noError(said("rect outline", overlay.rect(a, 0, 0, 640, 160, "#ff0000", 6)), "rect outline");
    assert.noError(said("text", overlay.text(a, 20, 16, "Micro Services overlay", 56, "#ffffff")), "text");
    assert.noError(said("line", overlay.line(a, 20, 100, 620, 100, "#00ff00", 4)), "line");
    assert.noError(said("text small", overlay.text(a, 20, 110, "run at " + new Date().toISOString(), 28, "#ffff00")), "text small");
    assert.noError(said("show", overlay.show(a)), "show");
  });

  test("a second overlay: shown, moved, cleared and drawn again", () => {
    assert.noError(said("rect", overlay.rect(b, 0, 0, 200, 200, "#0080ff", 8)), "rect");
    assert.noError(said("line", overlay.line(b, 0, 0, 200, 200, "#0080ff", 8)), "line");
    assert.noError(said("show second", overlay.show(b)), "show second");
    sleep(1000);
    assert.noError(said("move", overlay.move(b, 0.8, 0.7)), "move");
    // New content for the second overlay.
    assert.noError(said("clear", overlay.clear(b)), "clear");
    assert.noError(said("rect", overlay.rect(b, 0, 0, 200, 200, "#ffff00", 8)), "rect");
    assert.noError(said("text", overlay.text(b, 30, 70, "moved", 48, "#ffff00")), "text");
    assert.noError(said("show again", overlay.show(b)), "show again");
  });

  test("errors come back as values", () => {
    assert.isError(said("unknown overlay", overlay.show(99)), "show of an unknown overlay");
    assert.isError(said("bad colour", overlay.text(a, 0, 0, "x", 20, "red")), "text with a bad colour");
    const [none, tooLarge] = overlay.add(0, 0, 4000, 4000);
    log.info("too large", [none, tooLarge]);
    assert.equal(none, null, "add of 4000 x 4000 gives no overlay");
    assert.isError(tooLarge, "add of 4000 x 4000");
  });

  log.info("the overlays are in the video now");
  sleep(6000);

  test("remove, and remove twice", () => {
    assert.noError(said("remove second", overlay.remove(b)), "remove second");
    assert.isError(said("remove twice", overlay.remove(b)), "remove twice");
  });
  // The first overlay is left on purpose: it must disappear when the run ends.
}

log.info("done");
if (summary().failed) throw new Error("overlay test failed");

// The engine itself: timers, sleep, promises, and what plain JavaScript a script has.
// Run with: node scripts/camrun.mjs tests/core.js
import { test, assert, summary } from "std/test";

test("no browser objects, no way back to the host internals", () => {
  // @ts-ignore
  assert.ok(typeof window === "undefined" && typeof fetch === "undefined" && typeof document === "undefined", "no browser objects");
  // @ts-ignore
  assert.ok(typeof __host === "undefined" && typeof __lib === "undefined", "no way back to the host internals");
});

test("sleep blocks for about the time asked", () => {
  const t0 = Date.now();
  sleep(200);
  const took = Date.now() - t0;
  assert.ok(took >= 190 && took < 600, "200 ms asked, took " + took + " ms");
});

/** @type {string[]} */
const order = [];
setTimeout(() => order.push("b"), 120);
setTimeout(() => order.push("a"), 40);
const cancelled = setTimeout(() => order.push("never"), 60);
clearTimeout(cancelled);
let ticks = 0;
const every = setInterval(() => {
  ticks++;
  if (ticks === 3) clearInterval(every);
}, 30);

const value = await new Promise((resolve) => setTimeout(() => resolve(42), 250));
test("timers and top-level await", () => {
  assert.equal(value, 42, "top-level await waits for a timer");
  assert.equal(order.join(""), "ab", "timers fire in time order, cleared ones never");
  assert.equal(ticks, 3, "setInterval repeats until cleared");
});

test("endless recursion is a RangeError in the script", () => {
  let deep = "";
  try {
    (function again() {
      again();
    })();
  } catch (e) {
    deep = /** @type {Error} */ (e).name;
  }
  assert.equal(deep, "RangeError");
});

if (summary().failed) throw new Error("core test failed");

// std/test: checks and a tiny test runner for scripts.
//
//   import { test, assert, summary } from "std/test";
//   test("the model is known", () => {
//     const [model, err] = param.get("root.Brand.ProdShortName");
//     assert.noError(err);
//     assert.ok(model && model.length > 0, "model is not empty");
//   });
//   test("the model has a name", () => {
//     // assert.value takes the pair, fails the test when err is set, and returns the value, never null:
//     const model = assert.value(param.get("root.Brand.ProdShortName"));
//     assert.ok(model.length > 0, "model is not empty");
//   });
//   summary();
//
// A failed check throws. Inside `test` that marks the test as failed and the next test still runs;
// outside of `test` it ends the script, like any uncaught error.

let passed = 0;
let failed = 0;

/** What a failed check throws. */
export class AssertionError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "AssertionError";
  }
}

/** @param {unknown} value */
function show(value) {
  if (typeof value === "string") return JSON.stringify(value);
  try {
    const text = JSON.stringify(value);
    return text === undefined ? String(value) : text;
  } catch (e) {
    return String(value);
  }
}

/**
 * True when two values are the same: equal primitives, or objects and arrays with the same content.
 * @param {unknown} a
 * @param {unknown} b
 * @returns {boolean}
 */
function same(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  // Dates, regular expressions, maps and sets are compared by what they hold. Plain objects are
  // compared by their keys, whatever their prototype (a parser may build objects without one).
  if (a instanceof Date || b instanceof Date) return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
  if (a instanceof RegExp || b instanceof RegExp) return a instanceof RegExp && b instanceof RegExp && String(a) === String(b);
  if (a instanceof Map || b instanceof Map) {
    if (!(a instanceof Map && b instanceof Map) || a.size !== b.size) return false;
    return [...a].every(([key, value]) => b.has(key) && same(value, b.get(key)));
  }
  if (a instanceof Set || b instanceof Set) {
    if (!(a instanceof Set && b instanceof Set) || a.size !== b.size) return false;
    return [...a].every((value) => b.has(value));
  }
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((key) => Object.prototype.hasOwnProperty.call(b, key) && same(/** @type {any} */ (a)[key], /** @type {any} */ (b)[key]));
}

const checks = {
  /**
   * The value must be truthy. After it the editor knows that too: `assert.ok(value !== null)`.
   * @param {unknown} value
   * @param {string} [what] What was expected, for the message.
   * @returns {asserts value}
   */
  ok(value, what) {
    if (!value) throw new AssertionError(what || "expected a truthy value, got " + show(value));
  },
  /**
   * The two values must be the same. Objects and arrays are compared by content.
   * @param {unknown} actual
   * @param {unknown} expected
   * @param {string} [what] What is compared, for the message.
   */
  equal(actual, expected, what) {
    if (!same(actual, expected)) throw new AssertionError((what ? what + ": " : "") + "expected " + show(expected) + ", got " + show(actual));
  },
  /**
   * The error of a binding call must be null: `const [value, err] = ...; assert.noError(err);`
   * After it the editor knows that `err` is null, and with that that `value` is not.
   * @param {{ code: number, message: string } | null} err
   * @param {string} [what] What was called, for the message.
   * @returns {asserts err is null}
   */
  noError(err, what) {
    if (err) throw new AssertionError((what ? what + ": " : "") + "unexpected error " + err.code + ": " + err.message);
  },
  /**
   * The value of a call that must not fail. It takes the pair `[value, err]` as it is, throws when
   * `err` is set, and returns the value. The editor then knows that the value is not null, which
   * `assert.noError(err)` cannot tell it: `const model = assert.value(param.get("x"));`
   * @template T
   * @param {[T, null] | [null, { code: number, message: string }]} pair What the call returned.
   * @param {string} [what] What was called, for the message.
   * @returns {NonNullable<T>} The value.
   */
  value(pair, what) {
    if (!Array.isArray(pair) || pair.length !== 2) throw new TypeError("assert.value needs the [value, err] pair of a call");
    const [value, err] = pair;
    if (err) throw new AssertionError((what ? what + ": " : "") + "unexpected error " + err.code + ": " + err.message);
    return /** @type {NonNullable<T>} */ (value);
  },
  /**
   * The error of a binding call must be set. After it the editor knows that `err` is not null.
   * @param {{ code: number, message: string } | null} err
   * @param {string} [what] What was called, for the message.
   * @returns {asserts err}
   */
  isError(err, what) {
    if (!err) throw new AssertionError((what ? what + ": " : "") + "expected an error, got none");
  },
  /**
   * The function must throw.
   * @param {() => unknown} fn
   * @param {string} [what] What should have thrown, for the message.
   */
  throws(fn, what) {
    try {
      fn();
    } catch (e) {
      return;
    }
    throw new AssertionError((what ? what + ": " : "") + "expected it to throw");
  },
};

/**
 * Checks. Each one throws an AssertionError when it does not hold.
 *
 * The type is written out because the editor only narrows after `assert.noError(err)` when
 * `assert` has a declared type.
 * @type {typeof checks}
 */
export const assert = checks;

/**
 * Runs one test and logs "ok" or "FAIL" with its name. A test fails when it throws.
 * @param {string} name What the test shows.
 * @param {() => void} fn The test.
 * @returns {boolean} True when the test passed.
 */
export function test(name, fn) {
  try {
    const result = /** @type {unknown} */ (fn());
    // A test must be done when its function returns. An async function would pass before it has run.
    if (result && typeof (/** @type {any} */ (result).then) === "function") {
      /** @type {any} */ (result).then(undefined, () => {});
      throw new AssertionError("the test function is async: await what it needs before calling test(), or check the result outside of test()");
    }
  } catch (e) {
    failed++;
    log.error("FAIL  " + name + ": " + (e instanceof Error ? e.message : show(e)));
    return false;
  }
  passed++;
  log.info("ok    " + name);
  return true;
}

/**
 * Logs how many tests passed and failed, and returns the numbers.
 * @returns {{ passed: number, failed: number }}
 */
export function summary() {
  const text = passed + " passed, " + failed + " failed";
  if (failed) log.error(text);
  else log.info(text);
  return { passed, failed };
}

// std/inputs: the declaration, the defaults and the rules of every type.
// Run with: node scripts/camrun.mjs tests/std-inputs.js
// The saved values need the editor or the api: save some with PUT api/inputs/<file> and run a script that logs them.
import { test, assert, summary } from "std/test";
import { inputs, check, initial, problem } from "std/inputs";

test("inputs: the defaults, and the empty value of every type", () => {
  const got = inputs({
    name: { type: "text", default: "Vienna" },
    count: { type: "int", default: 3 },
    ratio: { type: "float", default: 0.5 },
    on: { type: "bool", default: true },
    side: { type: "select", default: "right", options: ["left", "right"] },
    tint: { type: "color", default: "#ffcc33" },
    at: { type: "time", default: "08:30" },
  });
  assert.equal(got, { name: "Vienna", count: 3, ratio: 0.5, on: true, side: "right", tint: "#ffcc33", at: "08:30" });
  assert.equal(Object.isFrozen(got), true, "the values cannot be changed by accident");
  const empty = inputs({
    a: { type: "text" }, b: { type: "int" }, c: { type: "float", min: 2 }, d: { type: "bool" }, e: { type: "select", options: [{ value: "x", label: "X" }, "y"] },
    f: { type: "color" }, g: { type: "password" }, h: { type: "url" }, i: { type: "time" }, j: { type: "int", max: -5 },
  });
  assert.equal(empty, { a: "", b: 0, c: 2, d: false, e: "x", f: "#ffffff", g: "", h: "", i: "00:00", j: -5 });
  assert.equal(inputs({}), {});
});

test("inputs: a mistake in the declaration throws a TypeError", () => {
  const bad = [
    null, [], "text", { a: null }, { a: { type: "number" } }, { a: {} }, { a: { type: "text", label: 1 } }, { a: { type: "int", min: "1" } },
    { a: { type: "int", min: 5, max: 1 } }, { a: { type: "select" } }, { a: { type: "select", options: [] } }, { a: { type: "select", options: [1] } },
    { a: { type: "text", pattern: "(" } }, { a: { type: "int", default: 1.5 } }, { a: { type: "int", default: 0, min: 1 } },
    { a: { type: "select", options: ["x"], default: "y" } }, { a: { type: "color", default: "red" } }, { a: { type: "bool", default: "yes" } },
  ];
  for (const spec of bad) {
    assert.equal(typeof problem(spec), "string", JSON.stringify(spec));
    let thrown = null;
    try {
      inputs(/** @type {any} */ (spec));
    } catch (e) {
      thrown = e;
    }
    assert.equal(thrown instanceof TypeError, true, JSON.stringify(spec));
  }
  assert.equal(problem({ a: { type: "text", label: "A", help: "h", group: "g", default: "" } }), null);
});

test("check: numbers", () => {
  assert.equal(check({ type: "int" }, 5), null);
  assert.equal(check({ type: "int" }, -5), null);
  assert.equal(check({ type: "int" }, 1.5), "must be a whole number");
  assert.equal(check({ type: "float" }, 1.5), null);
  for (const value of ["1", null, undefined, NaN, Infinity, true]) assert.equal(check({ type: "float" }, value), "must be a number", String(value));
  assert.equal(check({ type: "int", min: 1, max: 9 }, 0), "must be at least 1");
  assert.equal(check({ type: "int", min: 1, max: 9 }, 10), "must be at most 9");
  assert.equal(check({ type: "int", min: 1, max: 9 }, 1), null);
  assert.equal(check({ type: "int", min: 1, max: 9 }, 9), null);
});

test("check: bool, select, color and time", () => {
  assert.equal(check({ type: "bool" }, false), null);
  assert.equal(check({ type: "bool" }, 0), "must be true or false");
  assert.equal(check({ type: "corner" }, "bottom left"), null);
  assert.equal(check({ type: "corner" }, "middle"), "must be one of: top left, top right, bottom left, bottom right");
  assert.equal(initial({ type: "corner" }), "top left");
  const side = /** @type {const} */ ({ type: "select", options: ["left", { value: "right", label: "Right side" }] });
  assert.equal(check(side, "left"), null);
  assert.equal(check(side, "right"), null);
  assert.equal(check(side, "Right side"), "must be one of: left, right");
  assert.equal(check(side, 1), "must be text");
  for (const value of ["#ffcc33", "#FFCC33", "#000000"]) assert.equal(check({ type: "color" }, value), null, value);
  for (const value of ["ffcc33", "#fc3", "#ffcc33cc", "red", ""]) assert.equal(typeof check({ type: "color" }, value), "string", value);
  assert.equal(check({ type: "color", alpha: true }, "#ffcc33cc"), null);
  assert.equal(check({ type: "color", alpha: true }, "#ffcc33"), null);
  for (const value of ["00:00", "08:30", "23:59"]) assert.equal(check({ type: "time" }, value), null, value);
  for (const value of ["24:00", "8:30", "08:60", "0830", ""]) assert.equal(typeof check({ type: "time" }, value), "string", value);
});

test("line and area: points as fractions of the picture", () => {
  assert.equal(initial({ type: "line" }), [[0.25, 0.5], [0.75, 0.5]]);
  assert.equal(/** @type {number[][]} */ (initial({ type: "area" })).length, 4);
  assert.equal(check({ type: "line" }, [[0, 0], [1, 1]]), null);
  assert.equal(check({ type: "area" }, [[0, 0], [1, 0], [0.5, 1]]), null);
  for (const value of [null, "line", [], [[0, 0]], [[0, 0], [1, 1], [0, 1]], [[0, 0], [0, 0]], [[0, 0], [1.2, 1]], [[0, 0], [1]], [[0, 0], ["1", 1]]]) assert.equal(typeof check({ type: "line" }, value), "string", JSON.stringify(value));
  for (const value of [[[0, 0], [1, 1]], [[0, 0], [1, 0], [-0.1, 1]], new Array(17).fill([0.5, 0.5])]) assert.equal(typeof check({ type: "area" }, value), "string", JSON.stringify(value).slice(0, 40));
  const got = inputs({ gate: { type: "line", default: [[0.1, 0.2], [0.3, 0.4]] }, zone: { type: "area" } });
  assert.equal(got.gate, [[0.1, 0.2], [0.3, 0.4]]);
  assert.equal(got.zone.length, 4);
  assert.equal(typeof problem({ gate: { type: "line", default: [[0, 0]] } }), "string");
});

test("check: text, password and url", () => {
  assert.equal(check({ type: "text" }, ""), null);
  assert.equal(check({ type: "text", required: true }, ""), "must not be empty");
  assert.equal(check({ type: "password", required: true }, ""), "must not be empty");
  assert.equal(check({ type: "text" }, "two\nlines"), "must be one line");
  assert.equal(check({ type: "text", maxLength: 3 }, "abcd"), "must be at most 3 characters long");
  assert.equal(check({ type: "text" }, "x".repeat(500)), null);
  assert.equal(check({ type: "text" }, "x".repeat(501)), "must be at most 500 characters long");
  assert.equal(check({ type: "text", pattern: "[a-z]+" }, "abc"), null);
  assert.equal(check({ type: "text", pattern: "[a-z]+" }, "abc1"), "does not have the expected form");
  assert.equal(check({ type: "text", pattern: "[a-z]+" }, ""), null, "an empty text is only a matter of `required`");
  assert.equal(check({ type: "text" }, 5), "must be text");
  assert.equal(check({ type: "url" }, ""), null);
  assert.equal(check({ type: "url", required: true }, ""), "must not be empty");
  for (const value of ["https://example.com", "http://10.0.0.1:8080/a?b=c", "HTTPS://EXAMPLE.COM"]) assert.equal(check({ type: "url" }, value), null, value);
  for (const value of ["example.com", "ftp://example.com", "https://", "https://a b"]) assert.equal(typeof check({ type: "url" }, value), "string", value);
});

test("initial: the default wins, the empty value stays inside the limits", () => {
  assert.equal(initial({ type: "int", default: 7 }), 7);
  assert.equal(initial({ type: "int", min: 10 }), 10);
  assert.equal(initial({ type: "int", min: -10, max: 10 }), 0);
  assert.equal(initial({ type: "bool", default: true }), true);
  assert.equal(initial({ type: "select", options: ["a", "b"] }), "a");
});

summary();

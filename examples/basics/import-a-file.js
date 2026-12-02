// Use code from another file. A script is an ES module: it can import what other files export.
// This one imports from a library that ships with the app; your own files work the same way:
//   import { greet } from "./greeting.js";     with   export function greet(name) { ... }   in greeting.js
import { test, assert, summary } from "std/test";

test("one and one is two", () => {
  assert.equal(1 + 1, 2);
});
summary();

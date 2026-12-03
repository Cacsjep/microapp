// param: read and write parameters, and what failures look like.
// Run with: node scripts/camrun.mjs tests/param.js
import { test, assert, summary } from "std/test";

test("get reads a device parameter", () => {
  const model = assert.value(param.get("root.Brand.ProdShortName"), "get");
  log.info("model: " + model);
  assert.ok(model.length > 0, "the model is not empty");
});

test("an unknown parameter gives [null, err]", () => {
  const [none, err] = param.get("DoesNotExist");
  assert.equal(none, null, "the value");
  assert.isError(err, "get of an unknown parameter");
  assert.ok(typeof err.code === "number" && err.message.length > 0, "err has a code and a message, got " + JSON.stringify(err));
});

const value = "test " + Date.now();
test("set writes an app parameter, get reads it back", () => {
  assert.noError(param.set("Greeting", value), "set");
  assert.equal(param.get("Greeting")[0], value, "read back");
});

// The camera's own parameter list must show the new value (asked through the vapix package, if the device has it).
if (typeof vapix !== "undefined") {
  test("the camera's parameter list shows the new value", () => {
    const res = assert.value(vapix.get("/axis-cgi/param.cgi?action=list&group=Microservices.Greeting"), "param.cgi");
    assert.ok(res.body.includes(value), "the list has the value, got " + res.body.trim());
  });
}

test("set of an unknown parameter gives err", () => {
  assert.isError(param.set("DoesNotExist", "x"), "set");
});

test("a wrong argument type throws a TypeError", () => {
  let thrown = null;
  try {
    // @ts-expect-error
    param.get(42);
  } catch (e) {
    thrown = e;
  }
  assert.ok(thrown instanceof TypeError, "param.get(42) must throw a TypeError");
});

param.set("Greeting", "hello");
if (summary().failed) throw new Error("param test failed");

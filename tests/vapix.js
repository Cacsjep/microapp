// Test of the vapix package: every function, with read-only calls, plus the error cases.
// Run: node scripts/camrun.mjs tests/vapix.js
import { test, assert, summary } from "std/test";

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

test("get: a parameter list as text", () => {
  const res = assert.value(vapix.get("/axis-cgi/param.cgi?action=list&group=Brand.ProdShortName"), "get param.cgi");
  log.info("param.cgi: " + res.status + " " + res.contentType + " " + JSON.stringify(res.body.trim()));
  assert.equal(res.status, 200, "status");
  assert.ok(res.body.includes("ProdShortName="), "the body has the parameter");
  assert.ok(Object.isFrozen(res), "the response is frozen");
});

test("post: a JSON API", () => {
  const body = JSON.stringify({ apiVersion: "1.0", method: "getProperties", params: { propertyList: ["ProdShortName", "Version"] } });
  const res = assert.value(vapix.post("/axis-cgi/basicdeviceinfo.cgi", body, "application/json"), "post basicdeviceinfo.cgi");
  assert.equal(res.status, 200, "status");
  const list = JSON.parse(res.body).data.propertyList;
  log.info("basicdeviceinfo.cgi: " + res.contentType + " " + JSON.stringify(list));
  assert.equal(typeof list.ProdShortName, "string", "ProdShortName is text");
});

// The service account is an administrator: the list of users is for administrators only.
// Only the status is shown.
test("get pwdgrp.cgi (administrators only)", () => {
  const res = assert.value(vapix.get("/axis-cgi/pwdgrp.cgi?action=get"), "get pwdgrp.cgi");
  assert.equal(res.status, 200, "status");
});

test("an answer with an error status is a value, not an err", () => {
  const res = assert.value(vapix.get("/axis-cgi/no-such-endpoint.cgi"), "get unknown endpoint");
  assert.equal(res.status, 404, "status");
});

test("a response cannot be changed", () => {
  const [res] = vapix.get("/axis-cgi/param.cgi?action=list&group=Brand.Brand");
  assert.ok(!!res && Object.isFrozen(res), "the response is frozen");
});

// A JPEG picture starts with FF D8 and ends with FF D9.
test("getBytes: a snapshot as bytes", () => {
  const res = assert.value(vapix.getBytes("/axis-cgi/jpg/image.cgi?resolution=640x360"), "getBytes of a snapshot");
  const b = res.bytes;
  log.info("snapshot: " + res.status + " " + res.contentType + ", " + b.length + " bytes");
  assert.ok(res.status === 200 && b instanceof Uint8Array && b.length > 100 && b.length <= 4 * 1024 * 1024, "status 200 and a Uint8Array of at most 4 MB");
  assert.ok(res.contentType.startsWith("image/jpeg"), "content type image/jpeg, got " + res.contentType);
  assert.equal([b[0], b[1], b[b.length - 2], b[b.length - 1]], [0xff, 0xd8, 0xff, 0xd9], "JPEG magic FF D8 at the start, FF D9 at the end");
  assert.ok(Object.isFrozen(res), "the response is frozen");
  // The same picture as text is damaged: get replaces what is not UTF-8.
  const [text] = vapix.get("/axis-cgi/jpg/image.cgi?resolution=640x360");
  assert.ok(!!text && text.body.charCodeAt(0) === 0xfffd, "get of a picture is not usable, getBytes is");
});

test("getBytes: text, an error status, a wrong path, a wrong type", () => {
  const res = assert.value(vapix.getBytes("/axis-cgi/param.cgi?action=list&group=Brand.Brand"), "getBytes of a text answer");
  const text = String.fromCharCode(...res.bytes);
  assert.ok(res.status === 200 && text.includes("Brand="), "the bytes of the text, got " + JSON.stringify(text.trim()));
  const missing = assert.value(vapix.getBytes("/axis-cgi/no-such-endpoint.cgi"), "getBytes of an unknown endpoint");
  assert.ok(missing.status === 404 && missing.bytes instanceof Uint8Array, "status 404 with bytes, got " + missing.status);
  const [none, err] = vapix.getBytes("axis-cgi/jpg/image.cgi");
  assert.ok(none === null && !!err && err.code === 1, "getBytes of a wrong path is refused with 1, got " + JSON.stringify(err));
  // @ts-expect-error
  typeError("getBytes(42)", () => vapix.getBytes(42));
});

test("wrong paths: err with code 1, nothing is sent", () => {
  for (const path of ["axis-cgi/param.cgi", "http://10.0.0.1/", "/axis-cgi/param.cgi?a=b c", "/x HTTP/1.1\r\nHost: other", "/axis-cgi/å"]) {
    const [res, err] = vapix.get(path);
    assert.ok(res === null && !!err && err.code === 1, "get " + JSON.stringify(path) + " is refused with 1, got " + JSON.stringify(err));
  }
  const [res, err] = vapix.post("/axis-cgi/basicdeviceinfo.cgi", "{}", "application/json\r\nX-Other: 1");
  assert.ok(res === null && !!err && err.code === 1, "post with a line break in the content type is refused with 1, got " + JSON.stringify(err));
});

test("a wrong argument type throws a TypeError", () => {
  // @ts-expect-error
  typeError("get(42)", () => vapix.get(42));
});

if (summary().failed) throw new Error("vapix test failed");

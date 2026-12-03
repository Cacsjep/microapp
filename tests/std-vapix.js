// Test of std/vapix on the camera. It switches virtual input 60 and the first output port on and
// off again, and plays the first audio clip for a second. Nothing else is changed.
// Run: node scripts/camrun.mjs tests/std-vapix.js   (takes about 40 seconds: it waits between
// requests to the same address, which AXIS OS limits)
import { test, assert, summary } from "std/test";
import { call, params, setParam, deviceInfo, virtualInput, ports, setPort, ptz, clips, playClip, stopClip } from "std/vapix";

test("call unwraps data", () => {
  const [data, err] = call("/axis-cgi/basicdeviceinfo.cgi", "getProperties", { propertyList: ["ProdNbr", "Version"] });
  assert.noError(err, "getProperties");
  assert.ok(typeof data.propertyList.ProdNbr === "string" && data.propertyList.ProdNbr.length > 0, "a model");
  log.info("call: " + JSON.stringify(data));
});

test("call without apiVersion (getSupportedVersions)", () => {
  const [data, err] = call("/axis-cgi/basicdeviceinfo.cgi", "getSupportedVersions", null, "");
  assert.noError(err, "getSupportedVersions");
  assert.ok(Array.isArray(data.apiVersions) && data.apiVersions.length > 0, "versions");
  log.info("call: " + JSON.stringify(data));
});

test("call turns an error inside a 200 answer into err, with the API's code and message", () => {
  const [data, err] = call("/axis-cgi/time.cgi", "noSuchMethod");
  assert.equal(data, null);
  assert.isError(err, "noSuchMethod");
  log.info("call err: " + JSON.stringify(err));
  assert.ok(err && err.code >= 1000 && err.message.length > 0, "the API's own code");
});

test("call turns an error status into err", () => {
  const [data, err] = call("/axis-cgi/no-such-api.cgi", "getAll");
  assert.equal(data, null);
  assert.equal(err && err.code, 404);
  log.info("call err: " + JSON.stringify(err));
});

test("params lists a group, several groups and wildcards", () => {
  const [brand, err] = params("Brand");
  assert.noError(err, "Brand");
  if (!brand) return;
  assert.ok(brand["root.Brand.ProdNbr"].length > 0, "root.Brand.ProdNbr");
  assert.ok(Object.keys(brand).length >= 5, "the whole group");
  const [two, err2] = params("root.Brand.ProdShortName, Properties.API.HTTP.Version");
  assert.noError(err2, "two parameters");
  assert.equal(two && Object.keys(two).sort(), ["root.Brand.ProdShortName", "root.Properties.API.HTTP.Version"]);
  const [wild, err3] = params("Properties.API.*.Version");
  assert.noError(err3, "wildcard");
  assert.ok(wild && wild["root.Properties.API.HTTP.Version"] === "3", "wildcard finds the HTTP API version");
  log.info("params: " + JSON.stringify(two));
});

test("params of a group that does not exist is an err", () => {
  const [none, err] = params("NoSuchGroup.AtAll");
  assert.equal(none, null);
  assert.equal(err && err.code, 9);
  log.info("params err: " + JSON.stringify(err));
});

test("setParam writes a value (the same one again), and refuses an unknown parameter", () => {
  const [before, err] = params("Microservices.Greeting");
  assert.noError(err, "read");
  if (!before) return;
  const value = before["root.Microservices.Greeting"];
  assert.noError(setParam("Microservices.Greeting", value), "write with a short name");
  assert.noError(setParam("root.Microservices.Greeting", value), "write with root.");
  const bad = setParam("NoSuchGroup.AtAll", 1);
  assert.equal(bad && bad.code, 9);
  log.info("setParam err: " + JSON.stringify(bad));
});

test("deviceInfo", () => {
  const [info, err] = deviceInfo();
  assert.noError(err, "deviceInfo");
  if (!info) return;
  log.info("deviceInfo: " + JSON.stringify(info));
  assert.ok(info.model.length > 0 && info.name.includes(info.model), "model and name");
  assert.ok(/^[0-9A-F]{12}$/.test(info.serial), "serial");
  assert.ok(/^\d+\.\d+/.test(info.firmware), "firmware");
});

test("virtualInput switches on and off, and says whether the state changed", () => {
  const [on, err] = virtualInput(60, true);
  assert.noError(err, "on");
  assert.equal(on, true, "changed to on");
  const [off, err2] = virtualInput(60, false);
  assert.noError(err2, "off");
  assert.equal(off, true, "changed to off");
  const [none, err3] = virtualInput(999, true);
  assert.equal(none, null);
  log.info("virtualInput err: " + JSON.stringify(err3));
  assert.equal(err3 && err3.code, 20);
});

/** @type {string} The first output port, if the camera has one. */
let output = "";
/** @type {string} */
let input = "";

test("ports lists the I/O ports", () => {
  const [list, err] = ports();
  assert.noError(err, "ports");
  if (!list) return;
  log.info("ports: " + JSON.stringify(list));
  for (const p of list) {
    assert.ok(p.direction === "input" || p.direction === "output", "direction");
    assert.equal(p.active, p.state !== p.normalState, "active");
    if (p.direction === "output" && !output && !p.active) output = p.port;
    if (p.direction === "input" && !input) input = p.port;
  }
});

test("setPort makes an output active", () => {
  if (!output) {
    log.warn("no idle output port: not tested");
    return;
  }
  assert.noError(setPort(Number(output), true), "active");
  const [list, err] = ports();
  assert.noError(err, "ports");
  const now = list && list.find((p) => p.port === output);
  assert.ok(now && now.active && now.state !== now.normalState, "the port is active");
});

test("ptz: a clear err on a camera without PTZ (or the values on one that has it)", () => {
  const [pos, err] = ptz.position();
  if (!err) {
    log.info("ptz.position: " + JSON.stringify(pos));
    const [list, err2] = ptz.presets();
    assert.noError(err2, "presets");
    log.info("ptz.presets: " + JSON.stringify(list));
    return; // a camera with PTZ: nothing is moved by this test
  }
  log.info("ptz.position err: " + JSON.stringify(err));
  assert.equal(err.code, 8);
  const [list, err2] = ptz.presets();
  assert.equal(list, null);
  assert.equal(err2 && err2.code, 8, "presets");
  const err3 = ptz.move({ zoom: 1 });
  log.info("ptz.move err: " + JSON.stringify(err3));
  assert.equal(err3 && err3.code, 8, "move");
  const err4 = ptz.goto("Home");
  assert.equal(err4 && err4.code, 8, "goto");
  assert.throws(() => ptz.move({}), "move without a target");
  // @ts-expect-error
  assert.throws(() => ptz.move({ pan: "left" }), "move with a text");
});

/** @type {number} */
let clip = -1;

test("clips lists the audio clips", () => {
  const [list, err] = clips();
  if (err && err.code === 8) {
    log.info("clips err: " + JSON.stringify(err));
    return;
  }
  assert.noError(err, "clips");
  if (!list) return;
  log.info("clips: " + JSON.stringify(list));
  for (const c of list) assert.ok(Number.isInteger(c.id) && c.location.length > 0, "id and location");
  if (list.length) clip = list[0].id;
});

test("playClip plays a clip and stopClip stops it; an unknown clip is an err", () => {
  if (clip < 0) {
    const err = playClip(0);
    log.info("playClip err: " + JSON.stringify(err));
    assert.isError(err, "no clip to play");
    return;
  }
  assert.noError(playClip(clip), "play");
  sleep(1000);
  assert.noError(stopClip(), "stop");
  const err = playClip(clip === 0 ? 1 : 0);
  log.info("playClip err: " + JSON.stringify(err));
  assert.equal(err && err.code, 9, "a clip that does not exist");
});

test("a wrong argument type throws", () => {
  // @ts-expect-error
  assert.throws(() => call(1, "x"), "call(1)");
  // @ts-expect-error
  assert.throws(() => params(), "params()");
  // @ts-expect-error
  assert.throws(() => virtualInput("1", true), "virtualInput('1')");
  // @ts-expect-error
  assert.throws(() => setPort(1, "on"), "setPort(1, 'on')");
  // @ts-expect-error
  assert.throws(() => playClip("9"), "playClip('9')");
});

// The port address was asked four times by now: AXIS OS limits repeats, so wait before the rest.
if (output || input) {
  log.info("waiting 31 s before the port is switched back");
  sleep(31000);
}

test("setPort puts the output back to normal", () => {
  if (!output) return;
  assert.noError(setPort(output, false), "normal");
});

test("setPort refuses an input, or a port that does not exist", () => {
  const err = setPort(input || "77", true);
  log.info("setPort err: " + JSON.stringify(err));
  assert.equal(err && err.code, 9);
});

test("the ports are as they were", () => {
  const [list, err] = ports();
  assert.noError(err, "ports");
  for (const p of list || []) if (p.port === output) assert.equal(p.active, false, "the output is idle again");
});

if (summary().failed) throw new Error("std/vapix test failed");

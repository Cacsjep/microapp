// Test of `device` of std/vapix and of std/aoa with another device. The other device is played by
// the test server on a PC in the camera's network (an I/O module with two outputs, user "root"):
//   node tests/http-server.mjs 10.0.0.17
// Set HOST below to that PC, then run: node scripts/camrun.mjs tests/std-vapix-device.js
import { test, assert, summary } from "std/test";
import { device, deviceInfo } from "std/vapix";
import { scenarios, occupancy } from "std/aoa";

const HOST = "10.0.0.17:28719";
const io = device({ host: HOST, user: "root", password: "pass" });

test("deviceInfo of the other device, and of the camera itself in between", () => {
  const [other, err] = io.deviceInfo();
  assert.noError(err, "the other device");
  assert.equal(other && other.model, "P8221");
  const [own, ownErr] = deviceInfo();
  assert.noError(ownErr, "the camera");
  assert.ok(own && own.model !== "P8221", "the camera's own model: " + (own && own.model));
});

test("ports and setPort: two outputs are switched and read back", () => {
  const [before, err] = io.ports();
  assert.noError(err, "ports");
  assert.equal(before && before.length, 3);
  assert.equal(io.setPort(0, true), null, "output 1 on");
  assert.equal(io.setPort(1, true), null, "output 2 on");
  assert.equal(io.setPort(1, false), null, "output 2 off");
  const [after] = io.ports();
  assert.equal(JSON.stringify((after || []).map((p) => p.active)), "[true,false,false]");
  assert.equal(io.setPort(0, false), null, "output 1 off");
  const refused = io.setPort(2, true);
  assert.ok(refused && refused.code === 9 && /input/.test(refused.message), "an input cannot be switched: " + JSON.stringify(refused));
});

test("an older module without the port management API is switched with port.cgi", () => {
  const old = device({ host: "10.0.0.17:28720", user: "root", password: "pass" });
  /** What the server holds for the old module's two outputs. */
  const state = () => {
    const [res] = http.get("http://" + HOST + "/auth/stats");
    return res ? JSON.stringify(JSON.parse(res.body).old) : "";
  };
  assert.equal(old.setPort(0, true), null, "output 1 on");
  assert.equal(state(), '{"1":true,"2":false}');
  assert.equal(old.setPort(1, true), null, "output 2 on");
  assert.equal(old.setPort(0, false), null, "output 1 off");
  assert.equal(state(), '{"1":false,"2":true}');
  assert.equal(old.setPort(1, false), null, "output 2 off");
  const refused = old.setPort(7, true);
  assert.ok(refused && refused.code === 9, "a port that is not there: " + JSON.stringify(refused));
});

test("call reaches any JSON API of the device, with the API's own error", () => {
  const [, err] = io.call("/axis-cgi/io/portmanagement.cgi", "noSuchMethod");
  assert.ok(err && err.code === 2000, JSON.stringify(err));
});

test("a wrong password is err 401, a device that is not there err 3", () => {
  const [, wrong] = device({ host: HOST, user: "root", password: "wrong" }).ports();
  assert.ok(wrong && wrong.code === 401, JSON.stringify(wrong));
  const [, away] = device({ host: "10.0.0.17:9", user: "root", password: "pass", timeoutMs: 3000 }).ports();
  assert.ok(away && away.code === 3, JSON.stringify(away));
});

test("a host that is not an address throws", () => {
  for (const host of ["http://10.0.0.17", "10.0.0.17/path", "", "a b"]) {
    let thrown = null;
    try {
      device({ host, user: "root", password: "pass" });
    } catch (e) {
      thrown = e;
    }
    assert.ok(thrown instanceof TypeError, JSON.stringify(host));
  }
});

test("std/aoa asks the Object Analytics of the other device", () => {
  const [list, err] = scenarios(io);
  assert.noError(err, "scenarios");
  assert.equal(JSON.stringify(list), '[{"id":7,"name":"Gate","type":"occupancyInArea","classes":["human","vehicle"]}]');
  const [now, occErr] = occupancy("Gate", io);
  assert.noError(occErr, "occupancy");
  assert.ok(now && now.total === 3 && now.human === 2 && now.car === 1 && now.bus === 0 && now.time.length > 0, JSON.stringify(now));
  const [, missing] = occupancy("Door", io);
  assert.ok(missing && missing.code === 9 && /Gate/.test(missing.message), JSON.stringify(missing));
});

if (summary().failed) throw new Error("std/vapix device test failed");

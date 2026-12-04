// Test of std/overlays and of `events` and `request` of std/vapix on the camera. It adds a text
// overlay, a picture, a dynamic text and a privacy mask, and removes each again.
// Run: node scripts/camrun.mjs tests/std-overlays.js
import { test, assert, summary } from "std/test";
import { events, request } from "std/vapix";
import * as ov from "std/overlays";

/** A 16 x 16 picture, one colour, as a BMP file. */
function bmp() {
  const size = 16;
  const file = new Uint8Array(54 + size * size * 3).fill(0x40);
  const view = new DataView(file.buffer);
  file.fill(0, 0, 54);
  file[0] = 0x42;
  file[1] = 0x4d;
  view.setUint32(2, file.length, true);
  view.setUint32(10, 54, true);
  view.setUint32(14, 40, true);
  view.setInt32(18, size, true);
  view.setInt32(22, size, true);
  view.setUint16(26, 1, true);
  view.setUint16(28, 24, true);
  view.setUint32(34, size * size * 3, true);
  return file;
}

test("capabilities and the codes of a text", () => {
  const [can, err] = ov.capabilities();
  assert.noError(err, "capabilities");
  assert.ok(can && typeof can.numAvailableSlots === "number" && can.maxFontSize > can.minFontSize, JSON.stringify(can));
  const [codes, codesErr] = ov.modifiers();
  assert.noError(codesErr, "modifiers");
  assert.ok(codes && codes.time.includes("%T") && codes.date.includes("%F"), JSON.stringify(codes));
});

test("a text overlay is added, listed, changed and removed", () => {
  const [id, err] = ov.addText({ text: "std/overlays test %T", position: "bottomLeft", textColor: "white", textBGColor: "semiTransparent" });
  assert.noError(err, "addText");
  if (id === null) return;
  const [all, listErr] = ov.list();
  assert.noError(listErr, "list");
  const mine = all && all.texts.find((t) => t.identity === id);
  assert.ok(mine && mine.text === "std/overlays test %T" && mine.position === "bottomLeft", JSON.stringify(mine));
  assert.equal(ov.setText(id, { text: "changed", position: [0, 0.5], fontSize: 40 }), null, "setText");
  const [after] = ov.list();
  const now = after && after.texts.find((t) => t.identity === id);
  assert.ok(now && now.text === "changed" && now.fontSize === 40 && Array.isArray(now.position), JSON.stringify(now));
  const bad = ov.setText(id, { textColor: /** @type {any} */ ("pink") });
  assert.ok(bad && bad.code === 1306, "a colour that is none: " + JSON.stringify(bad));
  assert.equal(ov.remove(id), null, "remove");
  const gone = ov.remove(id);
  assert.ok(gone && gone.code === 1302, "removed twice: " + JSON.stringify(gone));
});

test("a dynamic text is set and read", () => {
  const text = "test " + Date.now() + " äö&=";
  assert.equal(ov.setDynamicText(16, text), null, "set");
  const [got, err] = ov.dynamicText(16);
  assert.noError(err, "get");
  assert.equal(got, text);
  assert.equal(ov.setDynamicText(16, ""), null, "cleared");
  let thrown = null;
  try {
    ov.dynamicText(17);
  } catch (e) {
    thrown = e;
  }
  assert.ok(thrown instanceof TypeError, "index 17 throws");
});

test("a picture is uploaded, shown, and deleted", () => {
  const name = "std-overlays-test.bmp";
  const [formats, formatsErr] = ov.imageFormats();
  assert.noError(formatsErr, "imageFormats");
  assert.ok(formats && formats.includes("bmp"), JSON.stringify(formats));
  const [before] = ov.images();
  for (const f of before || []) if (f.path.includes("std-overlays-test")) ov.deleteImage(f.path);
  const [path, err] = ov.uploadImage(name, bmp(), { alpha: "ffffff" });
  assert.noError(err, "uploadImage");
  if (path === null) return;
  log.info("uploaded as " + path);
  const [files, filesErr] = ov.images();
  assert.noError(filesErr, "images");
  assert.ok(files && files.some((f) => f.path === path), JSON.stringify(files));
  const [id, addErr] = ov.addImage({ overlayPath: path, position: "topRight" });
  assert.noError(addErr, "addImage");
  if (id !== null) {
    const inUse = ov.deleteImage(path);
    assert.ok(inUse && inUse.code >= 1011 && inUse.code <= 1014, "a picture in use is kept: " + JSON.stringify(inUse));
    assert.equal(ov.setImage(id, { position: "bottomRight" }), null, "setImage");
    const [all] = ov.list();
    assert.ok(all && all.images.some((i) => i.identity === id && i.position === "bottomRight"), JSON.stringify(all && all.images));
    assert.equal(ov.remove(id), null, "remove");
  }
  assert.equal(ov.deleteImage(path), null, "deleteImage");
  const [def, defErr] = ov.defaultImage();
  assert.noError(defErr, "defaultImage");
  assert.ok(def && def.length > 0, "the default picture: " + def);
});

test("a privacy mask is added, moved and removed", () => {
  const name = "std-overlays-test";
  ov.removeMask(name);
  const square = /** @type {[number, number][]} */ ([[0.1, 0.1], [0.3, 0.1], [0.3, 0.4], [0.1, 0.4]]);
  assert.equal(ov.addMask(name, square), null, "addMask");
  const twice = ov.addMask(name, square);
  assert.ok(twice && twice.code === 9, "the same name again: " + JSON.stringify(twice));
  const [all, err] = ov.masks();
  assert.noError(err, "masks");
  const mine = all && all.find((m) => m.name === name);
  assert.ok(mine && mine.enabled && mine.points.length === 4, JSON.stringify(mine));
  const xs = mine ? mine.points.map((p) => p[0]) : [];
  const ys = mine ? mine.points.map((p) => p[1]) : [];
  assert.ok(Math.abs(Math.min(...xs) - 0.1) < 0.01 && Math.abs(Math.max(...xs) - 0.3) < 0.01 && Math.abs(Math.max(...ys) - 0.4) < 0.01, "the corners come back as fractions: " + JSON.stringify(mine && mine.points));
  assert.equal(ov.setMask(name, [[0.5, 0.5], [0.9, 0.5], [0.7, 0.9]]), null, "setMask");
  const [moved] = ov.masks();
  const now = moved && moved.find((m) => m.name === name);
  assert.ok(now && now.points.length === 3, JSON.stringify(now));
  assert.equal(ov.removeMask(name), null, "removeMask");
  const gone = ov.removeMask(name);
  assert.ok(gone && gone.code === 9 && gone.message.length > 0, "removed twice: " + JSON.stringify(gone));
});

test("events lists the camera's events with their keys and a filter", () => {
  const [all, err] = events();
  assert.noError(err, "events");
  assert.ok(all && all.length > 10, "how many: " + (all && all.length));
  const [found] = events("virtualinput");
  const input = found && found[0];
  assert.ok(input && input.topic === "tns1:Device/tnsaxis:IO/VirtualInput" && input.state === true, JSON.stringify(input && input.topic));
  assert.equal(JSON.stringify(input && input.filter), '{"tns1:topic0":"Device","tnsaxis:topic1":"IO","tnsaxis:topic2":"VirtualInput","port":null,"active":null}');
  assert.ok(input && input.keys[0].values.includes("1"), "the ports are listed");
  const [sub, subErr] = event.subscribe({ ...(input ? input.filter : {}), port: 1 });
  assert.noError(subErr, "the filter is taken by event.subscribe");
  const [ev] = event.wait(sub || 0, 3000);
  assert.ok(ev && typeof ev.values.active === "boolean", "a state arrives at once: " + JSON.stringify(ev));
  for (const e of (events("ObjectAnalytics")[0] || [])) log.info(e.name + ": " + JSON.stringify(e.filter));
});

test("request gives any answer as it came", () => {
  const [res, err] = request("/axis-cgi/privacymask.cgi?query=listpxjson");
  assert.noError(err, "request");
  assert.ok(res && res.status === 200 && res.body.includes("listpx"), JSON.stringify(res));
  const [missing] = request("/axis-cgi/no-such.cgi");
  assert.ok(missing && missing.status === 404, JSON.stringify(missing && missing.status));
});

if (summary().failed) throw new Error("std/overlays test failed");

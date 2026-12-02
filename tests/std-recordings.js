// Test of std/recordings on the camera. Needs a disk "SD_DISK" (an SD card). It makes one short
// recording of its own and removes it again; no other recording is touched.
// Run: node scripts/camrun.mjs tests/std-recordings.js   (takes about 15 seconds)
import { test, assert, summary } from "std/test";
import { list, start, stop, remove, exportUrl } from "std/recordings";

const DISK = "SD_DISK";

test("list gives the newest recordings first, at most max", () => {
  const [items, err] = list({ max: 3 });
  assert.noError(err, "list");
  if (!items) return;
  log.info("list: " + JSON.stringify(items));
  assert.ok(items.length <= 3, "at most 3");
  for (const r of items) {
    assert.ok(r.id.length > 0 && r.disk.length > 0 && r.status.length > 0 && r.source.length > 0, "id, disk, status, source");
    assert.ok(!Number.isNaN(new Date(r.start).getTime()), "start is a time: " + r.start);
    assert.ok(r.stop === "" || new Date(r.stop).getTime() >= new Date(r.start).getTime(), "stop is empty or after start");
  }
  for (let i = 1; i < items.length; i++) assert.ok(items[i - 1].start >= items[i].start, "newest first");
});

test("list asks in pages when max is large, and gives no recording twice", () => {
  const [items, err] = list({ max: 620, disk: DISK });
  assert.noError(err, "list");
  if (!items) return;
  log.info("list with max 620: " + items.length + " recordings");
  assert.ok(items.length <= 620, "at most 620");
  assert.equal(new Set(items.map((r) => r.id)).size, items.length, "every id once");
});

test("list with from and to gives the recordings of that time", () => {
  const to = new Date();
  const from = new Date(to.getTime() - 24 * 3600000);
  const [items, err] = list({ from, to, max: 5 });
  assert.noError(err, "list");
  if (!items) return;
  log.info("list of the last 24 h: " + items.length + " recordings");
  for (const r of items) assert.ok(new Date(r.start).getTime() >= from.getTime() - 1000 && new Date(r.start).getTime() <= to.getTime() + 1000, "inside the time: " + r.start);
  const [none, err2] = list({ from: "2001-01-01T00:00:00Z", to: "2001-01-02T00:00:00Z" });
  assert.noError(err2, "list of 2001");
  assert.equal(none, [], "nothing was recorded in 2001");
});

/** @type {string} */
let id = "";
const began = new Date(Date.now() - 5000);

test("start begins a recording", () => {
  const [recordingId, err] = start(DISK, { videocodec: "h264", resolution: "640x360", fps: 5 });
  assert.noError(err, "start");
  if (!recordingId) return;
  id = recordingId;
  log.info("start: " + id);
});

if (id) sleep(4000);

test("the new recording is listed as recording", () => {
  assert.ok(id, "there is a recording");
  const [items, err] = list({ from: began, max: 50 });
  assert.noError(err, "list");
  const mine = items && items.find((r) => r.id === id);
  log.info("listed: " + JSON.stringify(mine));
  assert.ok(mine, "found in the list");
  if (!mine) return;
  assert.equal([mine.status, mine.stop, mine.disk], ["recording", "", DISK]);
});

test("stop ends it", () => {
  assert.ok(id, "there is a recording");
  assert.noError(stop(id), "stop");
});

if (id) sleep(2000);

test("the recording is listed as completed, with a stop time", () => {
  assert.ok(id, "there is a recording");
  const [items, err] = list({ from: began, max: 51 });
  assert.noError(err, "list");
  const mine = items && items.find((r) => r.id === id);
  log.info("listed: " + JSON.stringify(mine));
  assert.ok(mine, "found in the list");
  if (!mine) return;
  assert.equal(mine.status, "completed");
  const seconds = (new Date(mine.stop).getTime() - new Date(mine.start).getTime()) / 1000;
  assert.ok(seconds > 2 && seconds < 15, "a few seconds long: " + seconds);
});

test("exportUrl gives an address the camera accepts", () => {
  assert.ok(id, "there is a recording");
  const url = exportUrl(id);
  log.info("exportUrl: " + url);
  assert.equal(url, "/axis-cgi/record/export/exportrecording.cgi?schemaversion=1&recordingid=" + id + "&diskid=SD_DISK&exportformat=matroska");
  const cut = exportUrl(id, { from: new Date(0), to: "2026-01-01T00:00:00Z", disk: "NetworkShare" });
  assert.ok(cut.endsWith("&diskid=NetworkShare&exportformat=matroska&starttime=1970-01-01T00%3A00%3A00.000Z&stoptime=2026-01-01T00%3A00%3A00Z"), cut);
  // The download itself is binary, which a script cannot read. The camera's check of the same
  // request (properties.cgi takes the same query) says whether the export would work.
  const [res, err] = vapix.get(url.replace("exportrecording.cgi", "properties.cgi"));
  assert.noError(err, "properties.cgi");
  if (!res) return;
  log.info("export properties: " + (/<ExportProperties[^>]*>/.exec(res.body) || [res.body])[0]);
  assert.ok(res.body.includes('RecordingId="' + id + '"') && res.body.includes('ExportFormat="matroska"'), "the camera can export it");
});

test("remove deletes the test recording", () => {
  assert.ok(id, "there is a recording");
  assert.noError(remove(id), "remove");
  const [items, err] = list({ from: began, max: 52 });
  assert.noError(err, "list");
  assert.ok(items && !items.some((r) => r.id === id), "not listed any more");
});

test("errors of the camera are errs with its own text", () => {
  const [none, err] = start("NO_SUCH_DISK");
  assert.equal(none, null);
  log.info("start err: " + JSON.stringify(err));
  assert.equal(err && err.code, 9, "start on an unknown disk");
  const err2 = stop("no_such_recording");
  log.info("stop err: " + JSON.stringify(err2));
  assert.equal(err2 && err2.code, 9, "stop of an unknown recording");
  const err3 = remove("no_such_recording");
  log.info("remove err: " + JSON.stringify(err3));
  assert.equal(err3 && err3.code, 9, "remove of an unknown recording");
});

test("remove refuses 'all' and lists of ids without asking the camera", () => {
  for (const many of ["all", "ALL", "a,b", ""]) {
    const err = remove(many);
    assert.equal(err && err.code, 9, JSON.stringify(many));
  }
});

test("a wrong argument type throws", () => {
  // @ts-expect-error
  assert.throws(() => list({ max: "3" }), "max as text");
  assert.throws(() => list({ max: 0 }), "max 0");
  // @ts-expect-error
  assert.throws(() => list({ from: 5 }), "from as a number");
  // @ts-expect-error
  assert.throws(() => start(1), "start(1)");
  // @ts-expect-error
  assert.throws(() => stop(), "stop()");
  // @ts-expect-error
  assert.throws(() => exportUrl(), "exportUrl()");
});

if (summary().failed) throw new Error("std/recordings test failed");

// Test of std/time on the camera: local time, formatting, and a short schedule.
// Run: node scripts/camrun.mjs tests/std-time.js   (takes about 5 seconds)
import { test, assert, summary } from "std/test";
import { now, local, format, until, every } from "std/time";

// What Date gives inside the sandbox: UTC, no zone data.
const d = new Date();
log.info("Date inside the script: " + d.toString() + ", getTimezoneOffset() = " + d.getTimezoneOffset());

test("Date in the sandbox is UTC", () => {
  assert.equal(d.getTimezoneOffset(), 0);
  assert.equal(d.getHours(), d.getUTCHours());
});

test("now gives the camera's local time", () => {
  const [t, err] = now();
  assert.noError(err, "now");
  if (!t) return;
  log.info("now: " + JSON.stringify(t));
  assert.ok(t.year >= 2024 && t.month >= 1 && t.month <= 12 && t.day >= 1 && t.day <= 31, "a date");
  assert.ok(t.hour >= 0 && t.hour <= 23 && t.minute >= 0 && t.minute <= 59 && t.second >= 0 && t.second <= 59, "a time of day");
  assert.ok(t.weekday >= 0 && t.weekday <= 6, "a weekday");
  assert.ok(Number.isInteger(t.offsetMinutes) && Math.abs(t.offsetMinutes) <= 14 * 60, "an offset");
  assert.ok(t.zone.length > 0, "a zone");
  // The same moment, worked out from UTC and the offset.
  const shifted = new Date(Date.now() + t.offsetMinutes * 60000);
  assert.equal(t.weekday, shifted.getUTCDay(), "weekday");
  assert.ok(Math.abs(t.hour * 60 + t.minute - (shifted.getUTCHours() * 60 + shifted.getUTCMinutes())) <= 1, "hour and minute");
});

test("now agrees with what the camera says itself", () => {
  const [res, err] = vapix.post("/axis-cgi/time.cgi", JSON.stringify({ apiVersion: "1.0", method: "getDateTimeInfo" }), "application/json");
  assert.noError(err, "time.cgi");
  if (!res) return;
  const data = JSON.parse(res.body).data;
  log.info("camera: local " + data.localDateTime + ", zone " + data.timeZone + ", posix " + data.posixTimeZone);
  const [t] = now();
  assert.ok(t, "now");
  if (!t) return;
  assert.equal(format(t, "YYYY-MM-DDTHH:mm").slice(0, 15), String(data.localDateTime).slice(0, 15), "date, hour and tens of minutes");
  assert.equal(format(t, "Z"), String(data.localDateTime).slice(-6), "offset");
  assert.equal(t.zone, data.timeZone, "zone");
});

test("format", () => {
  const t = { year: 2026, month: 3, day: 9, hour: 7, minute: 5, second: 0, weekday: 1, offsetMinutes: -210, zone: "America/St_Johns" };
  assert.equal(format(t, "YYYY-MM-DD HH:mm:ss"), "2026-03-09 07:05:00");
  assert.equal(format(t, "dddd, DD MMMM YYYY"), "Monday, 09 March 2026");
  assert.equal(format(t, "ddd DD MMM YY Z"), "Mon 09 Mar 26 -03:30");
  assert.equal(format(t, "[Day DD is] DD [at HH:mm:] HH:mm"), "Day DD is 09 at HH:mm: 07:05");
  assert.equal(format(t, "no tokens here"), "no tokens here");
});

test("local converts a Date, and format takes a Date", () => {
  const date = new Date("2026-06-15T12:00:00Z");
  const [t, err] = local(date);
  assert.noError(err, "local");
  if (!t) return;
  assert.equal(t.hour * 60 + t.minute, (12 * 60 + t.offsetMinutes + 1440) % 1440, "12:00 UTC plus the offset");
  assert.equal(format(date, "HH:mm"), format(t, "HH:mm"));
});

test("until", () => {
  const [seconds, err] = until("every 10 seconds");
  assert.noError(err, "until");
  assert.ok(seconds !== null && seconds > 0 && seconds <= 10000, "at most 10 s to the next step of 10 s, got " + seconds);
  const [midnight] = until("00:00");
  const [t] = now();
  assert.ok(midnight !== null && t !== null, "values");
  if (midnight === null || t === null) return;
  const left = 86400000 - (t.hour * 3600 + t.minute * 60 + t.second) * 1000;
  assert.ok(Math.abs(midnight - left) < 2000, "to local midnight: " + midnight + " ms, expected about " + left);
  const [week] = until("mon 00:00");
  assert.ok(week !== null && week > 0 && week <= 7 * 86400000, "within a week");
  log.info("until 00:00: " + (midnight / 3600000).toFixed(2) + " h, until mon 00:00: " + ((week || 0) / 3600000).toFixed(2) + " h");
});

test("a text that is not a schedule throws a TypeError", () => {
  for (const spec of ["", "25:00", "8", "every 0 minutes", "every 2 days", "monday 08:00", "08:00 weekdays"]) {
    let thrown = null;
    try {
      until(spec);
    } catch (e) {
      thrown = e;
    }
    assert.ok(thrown instanceof TypeError, JSON.stringify(spec) + " must throw a TypeError");
  }
  // @ts-expect-error
  assert.throws(() => every("08:00", "not a function"), "every without a function");
  // @ts-expect-error
  assert.throws(() => format("now", "HH"), "format of a text");
});

// A schedule: fires on full seconds until it is cancelled. The script ends when no timer is left.
/** @type {number[]} */
const fired = [];
const giveUp = setTimeout(() => finish("the schedule did not fire three times in 10 s"), 10000);
const [cancel, err] = every("every second", (t) => {
  fired.push(Date.now());
  log.info("fired at " + format(t, "HH:mm:ss") + ", " + (Date.now() % 1000) + " ms after the full second");
  if (fired.length === 3) finish("");
});
if (err) finish("every: " + err.message);

// A schedule far away keeps no script alive once it is cancelled.
const [cancelFar, errFar] = every("weekdays 08:00", () => log.error("this must never fire"));
if (cancelFar) cancelFar();

/** @param {string} problem */
function finish(problem) {
  clearTimeout(giveUp);
  if (cancel) cancel();
  test("every fires on the second, three times, and can be cancelled from inside", () => {
    assert.equal(problem, "");
    assert.noError(errFar, "every far away");
    assert.equal(fired.length, 3);
    for (const at of fired) assert.ok(at % 1000 < 300, "close to the full second: " + (at % 1000) + " ms");
    assert.ok(fired[2] - fired[0] > 1700 && fired[2] - fired[0] < 2300, "two seconds from the first to the third");
  });
  if (summary().failed) throw new Error("std/time test failed");
}

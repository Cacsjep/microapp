// std/time: the camera's local time, and schedules.
//
//   import { now, format, until, every } from "std/time";
//   const [t, err] = now();
//   if (!err) log.info(format(t, "dddd DD.MM.YYYY HH:mm:ss Z"), t.zone);
//
//   const [cancel, err2] = every("weekdays 08:00", (t) => log.info("Good morning, it is " + format(t, "HH:mm")));
//
// Inside a script `new Date()` is always UTC: the engine has no time zone data, so getHours() is
// the UTC hour and getTimezoneOffset() is 0. This library asks the camera (the VAPIX Time API)
// for its time zone and current offset, and works out local time from that.
//
// The offset is read again at most once a minute and, while a schedule is pending, at least every
// 15 minutes and before each firing. A change to or from daylight saving time is therefore
// followed during a long run.
//
// A script with a pending schedule keeps running: the run only ends when every schedule is
// cancelled (call the function that `every` returned) or Stop is pressed.

/** @typedef {{ code: number, message: string }} Err */

/**
 * A moment in the camera's local time.
 * `month` is 1 to 12, `weekday` is 0 (Sunday) to 6 (Saturday), `offsetMinutes` is local time minus
 * UTC in minutes (60 for UTC+1), `zone` is the camera's time zone, for example "Europe/Berlin".
 * @typedef {{ year: number, month: number, day: number, hour: number, minute: number, second: number, weekday: number, offsetMinutes: number, zone: string }} Time
 */

/** @typedef {{ every: number, days: null, at: 0 } | { every: 0, days: boolean[], at: number }} Plan */

const DAY = 86400000;
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const SHORT = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const JSON_TYPE = "application/json";

/** How long a read offset is used before the camera is asked again, in milliseconds. */
const FRESH = 60000;
/** The longest wait of a schedule before it looks at the offset again, in milliseconds. */
const STEP = 15 * 60000;

/** @type {{ offset: number, zone: string, read: number } | null} The last answer of the camera. */
let known = null;
let warned = false;

/**
 * "2026-12-01T19:14:03+01:00" gives 60.
 * @param {unknown} local
 * @returns {number | null}
 */
function offsetOf(local) {
  if (typeof local !== "string") return null;
  if (/[zZ]$/.test(local)) return 0;
  const m = /([+-])(\d\d):?(\d\d)$/.exec(local);
  if (!m) return null;
  return (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
}

/**
 * @param {number} offset Minutes.
 * @returns {string} "+01:00"
 */
function offsetText(offset) {
  const abs = Math.abs(offset);
  return (offset < 0 ? "-" : "+") + String(Math.floor(abs / 60)).padStart(2, "0") + ":" + String(abs % 60).padStart(2, "0");
}

/**
 * Asks the camera for its offset and time zone.
 * @returns {[{ offset: number, zone: string, read: number }, null] | [null, Err]}
 */
function ask() {
  // The Time API. AXIS OS 12.4 and later also have its successor, which is asked when this one is gone.
  const [res, err] = vapix.post("/axis-cgi/time.cgi", JSON.stringify({ apiVersion: "1.0", method: "getDateTimeInfo" }), JSON_TYPE);
  if (err) return [null, err];
  /** @type {any} */
  let data = null;
  let zone = "";
  try {
    if (res.status === 200) {
      const answer = JSON.parse(res.body);
      if (answer.error) return [null, { code: Number(answer.error.code) || 7, message: String(answer.error.message) }];
      data = answer.data;
      zone = String((data && (data.timeZone || data.posixTimeZone)) || "");
    } else if (res.status === 404) {
      const [res2, err2] = vapix.get("/config/rest/time/v2");
      if (err2) return [null, err2];
      if (res2.status !== 200) return [null, { code: res2.status, message: "The camera answered " + res2.status + " to the time request" }];
      const all = JSON.parse(res2.body).data;
      data = all.time;
      zone = String((all.timeZone && all.timeZone.activeTimeZone) || "");
    } else {
      return [null, { code: res.status, message: "The camera answered " + res.status + " to the time request" }];
    }
  } catch (e) {
    data = null;
  }
  const offset = offsetOf(data && data.localDateTime);
  if (offset === null) return [null, { code: 7, message: "The camera's answer has no local time" }];
  return [{ offset, zone: zone || "UTC" + offsetText(offset), read: Date.now() }, null];
}

/**
 * The offset and zone, from the camera when the last answer is older than a minute.
 * @returns {[{ offset: number, zone: string, read: number }, null] | [null, Err]}
 */
function current() {
  const age = known ? Date.now() - known.read : -1;
  if (known && age >= 0 && age < FRESH) return [known, null];
  const [fresh, err] = ask();
  if (err) return [null, err];
  known = fresh;
  return [fresh, null];
}

/**
 * @param {number} utc Milliseconds since 1970, UTC.
 * @param {{ offset: number, zone: string }} z
 * @returns {Time}
 */
function toTime(utc, z) {
  const d = new Date(utc + z.offset * 60000);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds(),
    weekday: d.getUTCDay(),
    offsetMinutes: z.offset,
    zone: z.zone,
  };
}

/**
 * The current date and time in the camera's local time.
 * @returns {[Time, null] | [null, Err]} The time, or why the camera's time zone could not be read.
 * @example
 * const [t, err] = now();
 * if (!err && t.hour >= 22) log.info("It is late in " + t.zone);
 */
export function now() {
  const [z, err] = current();
  if (err) return [null, err];
  return [toTime(Date.now(), z), null];
}

/**
 * Converts a Date to the camera's local time. It uses the offset that is valid now, so a date on
 * the other side of a daylight saving change comes out one hour off.
 * @param {Date} date The moment.
 * @returns {[Time, null] | [null, Err]} The time, or why the camera's time zone could not be read.
 * @example
 * const [t, err] = local(new Date("2026-12-01T18:00:00Z"));
 * if (!err) log.info(t.hour); // 19 on a camera in Berlin
 */
export function local(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) throw new TypeError("date must be a valid Date");
  const [z, err] = current();
  if (err) return [null, err];
  return [toTime(date.getTime(), z), null];
}

/**
 * Writes a time as text.
 *
 * Tokens: YYYY year, YY two digit year, MM month, DD day, HH hour (00 to 23), mm minute, ss second,
 * dddd weekday ("Monday"), ddd short weekday ("Mon"), MMMM month name ("December"), MMM short
 * month name ("Dec"), Z offset ("+01:00"). Text in [square brackets] is copied as it is. Names
 * are English.
 * @param {Time | Date} time A time from `now` or `local`. A Date is converted to the camera's local time first; when the camera's time zone cannot be read it is shown in UTC.
 * @param {string} pattern For example "YYYY-MM-DD HH:mm:ss".
 * @returns {string}
 * @example
 * const [t, err] = now();
 * if (!err) log.info(format(t, "ddd DD MMM YYYY, HH:mm [local time]"));
 */
export function format(time, pattern) {
  if (typeof pattern !== "string") throw new TypeError("pattern must be text");
  /** @type {Time} */
  let t;
  if (time instanceof Date) {
    if (Number.isNaN(time.getTime())) throw new TypeError("time must be a valid Date");
    const [z] = current();
    t = toTime(time.getTime(), z || { offset: 0, zone: "UTC" });
  } else if (time && typeof time === "object" && typeof time.year === "number") {
    t = time;
  } else {
    throw new TypeError("time must be a time from now() or a Date");
  }
  /** @param {number} n */
  const two = (n) => String(n).padStart(2, "0");
  return pattern.replace(/\[([^\]]*)\]|YYYY|YY|MMMM|MMM|MM|DD|dddd|ddd|HH|mm|ss|Z/g, (token, literal) => {
    switch (token) {
      case "YYYY": return String(t.year).padStart(4, "0");
      case "YY": return two(t.year % 100);
      case "MMMM": return MONTHS[t.month - 1];
      case "MMM": return MONTHS[t.month - 1].slice(0, 3);
      case "MM": return two(t.month);
      case "DD": return two(t.day);
      case "dddd": return WEEKDAYS[t.weekday];
      case "ddd": return WEEKDAYS[t.weekday].slice(0, 3);
      case "HH": return two(t.hour);
      case "mm": return two(t.minute);
      case "ss": return two(t.second);
      case "Z": return offsetText(t.offsetMinutes);
      default: return literal;
    }
  });
}

/**
 * Reads a schedule text. A text that is not a schedule is a mistake in the script: TypeError.
 * @param {string} spec
 * @returns {Plan}
 */
function plan(spec) {
  if (typeof spec !== "string") throw new TypeError("The schedule must be text");
  const text = spec.trim().toLowerCase().replace(/\s+/g, " ");
  const bad = () => new TypeError('"' + spec + '" is not a schedule. Examples: "08:00", "weekdays 08:00", "mon,wed,fri 07:30", "every 15 minutes"');

  const interval = /^every (?:(\d+) )?(second|minute|hour)s?$/.exec(text);
  if (interval) {
    const count = interval[1] === undefined ? 1 : Number(interval[1]);
    const every = count * (interval[2] === "second" ? 1000 : interval[2] === "minute" ? 60000 : 3600000);
    if (count < 1 || every > DAY) throw bad();
    return { every, days: null, at: 0 };
  }

  const m = /^(?:([a-z,-]+) )?(\d{1,2}):(\d\d)(?::(\d\d))?$/.exec(text);
  if (!m) throw bad();
  const hour = Number(m[2]);
  const minute = Number(m[3]);
  const second = Number(m[4] || 0);
  if (hour > 23 || minute > 59 || second > 59) throw bad();
  const days = [false, false, false, false, false, false, false];
  for (const part of (m[1] || "daily").split(",")) {
    if (part === "daily") days.fill(true);
    else if (part === "weekdays") days.fill(true, 1, 6);
    else if (part === "weekends") days[0] = days[6] = true;
    else {
      const [from, to] = part.split("-");
      const first = SHORT.indexOf(from);
      const last = to === undefined ? first : SHORT.indexOf(to);
      if (first < 0 || last < 0 || part.split("-").length > 2) throw bad();
      // "fri-mon" goes over the weekend.
      for (let d = first; ; d = (d + 1) % 7) {
        days[d] = true;
        if (d === last) break;
      }
    }
  }
  return { every: 0, days, at: (hour * 3600 + minute * 60 + second) * 1000 };
}

/**
 * The next moment of a plan after a moment. Both are local time as milliseconds, as if local time
 * were UTC.
 * @param {Plan} p
 * @param {number} after
 * @returns {number}
 */
function next(p, after) {
  const midnight = Math.floor(after / DAY) * DAY;
  if (p.days === null) {
    // Counted from local midnight, so "every 15 minutes" fires at :00, :15, :30 and :45.
    const t = midnight + (Math.floor((after - midnight) / p.every) + 1) * p.every;
    return Math.min(t, midnight + DAY);
  }
  for (let d = 0; d <= 7; d++) {
    const day = midnight + d * DAY;
    if (p.days[new Date(day).getUTCDay()] && day + p.at > after) return day + p.at;
  }
  return after + DAY; // not reached: a plan has at least one day
}

/**
 * How long it is until a schedule's next moment, in the camera's local time.
 * @param {string} spec A time of day such as "18:30" or "18:30:15", optionally with days ("weekdays 08:00", "sat,sun 10:00", "mon-thu 07:30"), or an interval ("every 15 minutes").
 * @returns {[number, null] | [null, Err]} Milliseconds, or why the camera's time zone could not be read.
 * @example
 * const [ms, err] = until("18:30");
 * if (!err) sleep(ms); // goes on at the next 18:30, local time
 */
export function until(spec) {
  const p = plan(spec);
  const [z, err] = current();
  if (err) return [null, err];
  const here = Date.now() + z.offset * 60000;
  return [next(p, here) - here, null];
}

/**
 * Calls a function on a schedule, in the camera's local time, until it is cancelled.
 *
 * Schedules: "08:00" (every day), "weekdays 08:00", "weekends 10:00", "mon,wed,fri 07:30",
 * "mon-thu 18:00:30", "every 15 minutes", "every 30 seconds", "every 2 hours", "every hour".
 * An interval is counted from local midnight: "every 15 minutes" fires at :00, :15, :30 and :45.
 * Between two midnights it goes by elapsed time: when the clock changes (daylight saving time),
 * "every hour" still fires once an hour, no firing is skipped and none is doubled.
 *
 * The script keeps running while a schedule is pending. The function is called between other
 * work of the script, never in the middle of it: while the script is busy or sleeps, a firing
 * waits, and firings that were missed in that time are made up by one call, not by several.
 * @param {string} spec The schedule.
 * @param {(time: Time) => void} fn Called at each firing, with the local time.
 * @returns {[() => void, null] | [null, Err]} A function that cancels the schedule, or why the camera's time zone could not be read (then nothing is scheduled).
 * @example
 * const [cancel, err] = every("every 15 minutes", (t) => log.info("It is " + format(t, "HH:mm")));
 * if (err) log.error(err.message);
 * // later, to let the script end: cancel();
 */
export function every(spec, fn) {
  const p = plan(spec);
  if (typeof fn !== "function") throw new TypeError("fn must be a function");
  const [first, err] = current();
  if (err) return [null, err];
  let z = first;
  let stopped = false;
  let timer = 0;
  // The target of a time of day is local time. The target of an interval is UTC: it fires by
  // elapsed time, so a clock change neither skips nor doubles a firing.
  const interval = p.days === null;
  const shift = () => (interval ? 0 : z.offset * 60000);
  let target = next(p, Date.now() + z.offset * 60000) - (interval ? z.offset * 60000 : 0);

  const arm = () => {
    const wait = target - (Date.now() + shift());
    timer = setTimeout(step, Math.max(1, Math.min(wait, STEP)));
  };
  const step = () => {
    if (stopped) return;
    // The offset may have changed (daylight saving time). When the camera does not answer, the last one stays.
    const [fresh, failed] = current();
    if (fresh) z = fresh;
    else if (!warned) {
      warned = true;
      log.warn("std/time: the camera's time zone could not be read, the last offset stays in use: " + failed.message);
    }
    const utc = Date.now();
    const here = utc + z.offset * 60000;
    if (utc + shift() < target) {
      arm();
      return;
    }
    if (interval) {
      // The next whole interval after now (missed ones are made up by this one call), or the next
      // local midnight when that comes first: the count starts again there.
      const midnight = (Math.floor(here / DAY) + 1) * DAY - z.offset * 60000;
      target = Math.min(target + (Math.floor((utc - target) / p.every) + 1) * p.every, midnight);
    } else {
      // A time of day does not fire twice when the clock is set back.
      target = next(p, Math.max(here, target));
    }
    arm(); // before the call, so that the function can cancel its own schedule
    fn(toTime(utc, z));
  };
  arm();
  return [
    () => {
      stopped = true;
      clearTimeout(timer);
    },
    null,
  ];
}

// std/recordings: the camera's own recordings on its SD card or network share (edge storage).
//
//   import { list, start, stop, exportUrl } from "std/recordings";
//   const [id, err] = start("SD_DISK");
//   if (err) log.error(err.message);
//   else {
//     sleep(5000);
//     stop(id);
//     log.info("Download it from", exportUrl(id));
//   }
//
// Built on the `vapix` package and std/xml. Times are UTC texts as the camera writes them, for
// example "2026-12-01T18:13:56.612941Z": `new Date(text)` reads them.
//
// The codes of an err: 1 to 6 no answer came (the codes of the `vapix` package), 7 the camera's
// answer could not be understood, 9 the camera refused the request (the message is the camera's
// own text), 100 to 599 the HTTP status when the camera answered with an error status.
//
// Note: starting and stopping a recording by request (record.cgi, stop.cgi) is marked as
// deprecated by Axis and announced to be removed in AXIS OS 13.

import { parse, find, findAll } from "./xml.js";

/** @typedef {{ code: number, message: string }} Err */

/**
 * One recording. `stop` is "" while it is still recording. `status` is "recording", "completed"
 * or another word of the camera. `source` is the video channel, `disk` the disk it is stored on.
 * `type` says what started it ("triggered", "continuous", "scheduled").
 * @typedef {{ id: string, start: string, stop: string, source: string, disk: string, status: string, type: string }} Recording
 */

/** How many recordings are asked for in one request. */
const PAGE = 500;

/**
 * A GET whose answer must be XML with status 200.
 * @param {string} path
 * @returns {[import("./xml.js").Node, null] | [null, Err]} The root element.
 */
function getXml(path) {
  const [res, err] = vapix.get(path);
  if (err) return [null, err];
  if (res.status !== 200) return [null, { code: res.status, message: "The camera answered " + res.status }];
  const [root, bad] = parse(res.body);
  if (bad) return [null, { code: 7, message: "The camera's answer could not be read: " + bad.message }];
  return [root, null];
}

/**
 * A moment as the camera wants it: UTC, ISO 8601.
 * @param {Date | string | undefined} value
 * @param {string} what
 * @returns {string} "" when there is none.
 */
function moment(value, what) {
  if (value === undefined || value === "") return "";
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new TypeError(what + " is not a valid date");
    return value.toISOString();
  }
  if (typeof value === "string") return value;
  throw new TypeError(what + " must be a Date or a UTC time as text");
}

/**
 * The answer of record.cgi, stop.cgi and remove.cgi: one element with result="OK" or an error text.
 * @param {string} path
 * @param {string} name The element's name.
 * @returns {[import("./xml.js").Node, null] | [null, Err]}
 */
function command(path, name) {
  const [root, err] = getXml(path);
  if (err) return [null, err];
  const node = root.name === name ? root : find(root, name);
  if (!node) return [null, { code: 7, message: "The camera's answer has no <" + name + ">" }];
  if (node.attributes.result !== "OK") return [null, { code: 9, message: node.attributes.errormsg || "The camera refused the request" }];
  return [node, null];
}

/**
 * Lists recordings, the newest first.
 *
 * With `from` or `to`, the recordings that have a part in that time are listed, and the camera
 * cuts their `start` and `stop` to it.
 * @param {{ from?: Date | string, to?: Date | string, max?: number, disk?: string }} [options] `from` and `to`: a Date, or a UTC time as text ("2026-12-01T18:00:00Z"). `max`: how many recordings at most, 100 when left out. `disk`: only this disk, for example "SD_DISK".
 * @returns {[Recording[], null] | [null, Err]}
 * @example
 * const [items, err] = list({ from: new Date(Date.now() - 3600000), max: 10 });
 * if (!err) for (const r of items) log.info(r.id, r.start, r.stop || "still recording");
 */
export function list(options) {
  if (options !== undefined && (options === null || typeof options !== "object")) throw new TypeError("options must be an object");
  const o = options || {};
  const max = o.max === undefined ? 100 : o.max;
  if (typeof max !== "number" || !Number.isInteger(max) || max < 1) throw new TypeError("max must be a whole number, 1 or more");
  if (o.disk !== undefined && typeof o.disk !== "string") throw new TypeError("disk must be text");
  const from = moment(o.from, "from");
  const to = moment(o.to, "to");
  let query = from || to ? "" : "recordingid=all";
  if (from) query += "starttime=" + encodeURIComponent(from);
  if (to) query += (query ? "&" : "") + "stoptime=" + encodeURIComponent(to);
  if (o.disk) query += "&diskid=" + encodeURIComponent(o.disk);

  /** @type {Recording[]} */
  const items = [];
  // A new recording that starts between two requests moves the list: no recording is given twice.
  const seen = new Set();
  for (let at = 0; items.length < max; ) {
    const want = Math.min(PAGE, max - items.length);
    const [root, err] = getXml("/axis-cgi/record/list.cgi?" + query + "&maxnumberofresults=" + want + "&startatresultnumber=" + at);
    if (err) return [null, err];
    const found = findAll(root, "recording");
    at += found.length;
    const before = items.length;
    for (const node of found) {
      const a = node.attributes;
      if (seen.has(a.recordingid)) continue;
      seen.add(a.recordingid);
      items.push({
        id: a.recordingid || "",
        start: a.starttime || "",
        stop: a.stoptime || "",
        source: a.source || "",
        disk: a.diskid || "",
        status: a.recordingstatus || "",
        type: a.recordingtype || "",
      });
    }
    // The last page, or a page of recordings that were all seen already: the end either way.
    if (found.length < want || items.length === before) break;
  }
  return [items, null];
}

/**
 * Starts a recording on a disk. It records until `stop` is called.
 * @param {string} diskId The disk: "SD_DISK" for the SD card, "NetworkShare" for a network share.
 * @param {string | Record<string, string | number>} [options] Stream settings, as an object ({ videocodec: "h264", resolution: "1280x720", fps: 15 }) or as text ("streamprofile=MyProfile"). The camera's default stream when left out.
 * @returns {[string, null] | [null, Err]} The id of the new recording.
 * @example
 * const [id, err] = start("SD_DISK", { resolution: "1280x720", fps: 15 });
 * if (err) log.error(err.message);
 */
export function start(diskId, options) {
  if (typeof diskId !== "string") throw new TypeError("diskId must be text");
  let stream = "";
  if (typeof options === "string") stream = options;
  else if (options !== undefined && options !== null && typeof options === "object") stream = Object.keys(options).map((key) => key + "=" + options[key]).join("&");
  else if (options !== undefined) throw new TypeError("options must be an object or text");
  const [node, err] = command("/axis-cgi/record/record.cgi?diskid=" + encodeURIComponent(diskId) + (stream ? "&options=" + encodeURIComponent(stream) : ""), "record");
  if (err) return [null, err];
  if (!node.attributes.recordingid) return [null, { code: 7, message: "The camera's answer has no recording id" }];
  return [node.attributes.recordingid, null];
}

/**
 * Stops a recording.
 * @param {string} recordingId The id that `start` or `list` gave.
 * @returns {Err | null} null when the camera took the command. Stopping a recording that has ended is no error.
 * @example
 * const err = stop(id);
 * if (err) log.error(err.message);
 */
export function stop(recordingId) {
  if (typeof recordingId !== "string") throw new TypeError("recordingId must be text");
  const [, err] = command("/axis-cgi/record/stop.cgi?recordingid=" + encodeURIComponent(recordingId), "stop");
  return err;
}

/**
 * Deletes one recording from the disk. This cannot be undone.
 * @param {string} recordingId The id that `start` or `list` gave. Only a single id: "all" and lists are refused.
 * @returns {Err | null} null when the recording is gone.
 * @example
 * const err = remove(id);
 * if (err) log.error(err.message);
 */
export function remove(recordingId) {
  if (typeof recordingId !== "string") throw new TypeError("recordingId must be text");
  if (recordingId === "" || recordingId.toLowerCase() === "all" || recordingId.includes(",")) return { code: 9, message: "remove takes the id of one recording" };
  const [, err] = command("/axis-cgi/record/remove.cgi?recordingid=" + encodeURIComponent(recordingId), "remove");
  return err;
}

/**
 * Builds the address a browser can download a recording from, as a Matroska file (.mkv).
 * Nothing is sent to the camera. The address is a path on the camera: put "https://" and the
 * camera's address in front. The browser must be logged in to the camera.
 * @param {string} recordingId The id that `start` or `list` gave.
 * @param {{ from?: Date | string, to?: Date | string, disk?: string }} [options] `from` and `to` cut a part out: a Date, or a UTC time as text. `disk`: where the recording is stored, "SD_DISK" when left out (`list` gives it as `disk`).
 * @returns {string} The path, starting with "/axis-cgi/".
 * @example
 * const url = exportUrl(id, { from: "2026-12-01T18:00:00Z", to: "2026-12-01T18:00:30Z" });
 * log.info("Download: " + url);
 */
export function exportUrl(recordingId, options) {
  if (typeof recordingId !== "string") throw new TypeError("recordingId must be text");
  if (options !== undefined && (options === null || typeof options !== "object")) throw new TypeError("options must be an object");
  const o = options || {};
  if (o.disk !== undefined && typeof o.disk !== "string") throw new TypeError("disk must be text");
  const from = moment(o.from, "from");
  const to = moment(o.to, "to");
  return (
    "/axis-cgi/record/export/exportrecording.cgi?schemaversion=1&recordingid=" + encodeURIComponent(recordingId) +
    "&diskid=" + encodeURIComponent(o.disk || "SD_DISK") + "&exportformat=matroska" +
    (from ? "&starttime=" + encodeURIComponent(from) : "") +
    (to ? "&stoptime=" + encodeURIComponent(to) : "")
  );
}

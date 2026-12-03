// std/scene: the objects the camera sees (people, cars, ...) as tracks with a place in the picture.
//
//   import { watch, crossing, speed, isVehicle } from "std/scene";
//   const [scene, err] = watch();
//   if (err) throw new Error(err.message);
//   while (true) {
//     const [frame] = scene.next();
//     if (!frame) continue;
//     for (const track of frame.tracks) {
//       if (crossing(track, settings.gate)) log.info(track.kind + " " + track.id + " crossed the gate");
//       const kmh = speed(track, settings.first, settings.second, 10); // two lines, 10 m apart
//       if (kmh && isVehicle(track)) log.info(Math.round(kmh) + " km/h");
//     }
//   }
//
// The camera's analytics describe every picture they look at: which objects are in it, where, and
// which of them is the same object as before (the track id). This library reads that description
// from the Device Data Hub and keeps a register of the tracks, so a script gets each object with
// the place it had one picture earlier and can keep notes on it in `track.data`.
//
// Places are fractions of the picture: [0, 0] is the top left corner, [1, 1] the bottom right, the
// same as the "line" and "area" inputs and "std/geometry". A track is itself a point (`x`, `y`):
// by default the middle of the lower edge of its box, where the object stands on the ground.
//
// The register holds 64 tracks at most. A track leaves it when the camera says the object is gone,
// or when it was not seen for 5 seconds. The description needs a camera with scene metadata
// (AXIS OS 12 with object analytics); it comes a few times a second while something moves.
import { base64, utf8 } from "std/encoding";
import { crossed } from "std/geometry";

/** @typedef {{ code: number, message: string }} Err */

/**
 * An object the camera follows.
 * `id` is the camera's track id, the same for as long as the object is followed. `kind` is what it
 * is ("Human", "Car", "Truck", "Bus", "Bike", ... or "" when the camera does not know), `score`
 * how sure the camera is of that, 0 to 1. `box` is the box around it, `x` and `y` its place, `time`
 * the moment of that picture in milliseconds since 1970. `previous` is the place and time one
 * picture earlier, null at the first sighting. `since` is the time of the first sighting.
 * `data` is empty and belongs to the script: keep notes there, for example when a line was crossed.
 * @typedef {{ id: string, kind: string, score: number, box: { left: number, top: number, right: number, bottom: number }, x: number, y: number, time: number, previous: { x: number, y: number, time: number } | null, since: number, data: Record<string, any> }} Track
 */

/**
 * One picture as the camera describes it: `time` in milliseconds since 1970, `tracks` the objects
 * seen in it, `gone` the tracks that left the register with this picture.
 * @typedef {{ time: number, tracks: Track[], gone: Track[] }} Frame
 */

/**
 * @typedef {{ next: (ms?: number) => [Frame, null] | [null, null] | [null, Err], tracks: Map<string, Track>, close: () => void }} Scene
 */

const TOPIC = "mdb.com.axis.analytics_scene_description.v0.beta";
const MAX_TRACKS = 64;
const FORGET_AFTER = 5000;

/**
 * A number that may come as text.
 * @param {unknown} v
 * @returns {number | null}
 */
function num(v) {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

/**
 * The box of an observation in fractions of the picture, or null. The camera gives left, right, top
 * and bottom; older descriptions count from -1 to 1 with y upwards.
 * @param {any} o
 */
function boxOf(o) {
  const b = o && (o.bounding_box ?? o.boundingBox ?? o.box ?? o.bbox);
  if (!b || typeof b !== "object") return null;
  let left = num(b.left ?? b.x);
  let top = num(b.top ?? b.y);
  let right = num(b.right);
  let bottom = num(b.bottom);
  if (right === null && left !== null && num(b.width) !== null) right = left + /** @type {number} */ (num(b.width));
  if (bottom === null && top !== null && num(b.height) !== null) bottom = top + /** @type {number} */ (num(b.height));
  if (left === null || top === null || right === null || bottom === null) return null;
  if (left < 0 || right < 0 || top < 0 || bottom < 0) {
    left = (left + 1) / 2;
    right = (right + 1) / 2;
    top = (1 - top) / 2;
    bottom = (1 - bottom) / 2;
  }
  return { left: Math.min(left, right), top: Math.min(top, bottom), right: Math.max(left, right), bottom: Math.max(top, bottom) };
}

/**
 * The description inside a message of the data hub: plain JSON, or JSON wrapped as base64 text.
 * @param {string} text
 * @returns {any}
 */
function read(text) {
  try {
    let message = JSON.parse(text);
    if (message && typeof message.data === "string") {
      const [bytes, err] = base64.decode(message.data);
      if (err) return null;
      message = JSON.parse(utf8.decode(bytes));
    }
    return message && typeof message === "object" ? (message.frame ?? message) : null;
  } catch {
    return null;
  }
}

/** The kinds of object that count as a vehicle. */
const VEHICLES = ["Car", "Truck", "Bus", "Bike", "Vehicle", "Motorcycle", "Bicycle"];

/**
 * Whether a track is a vehicle: a car, truck, bus or bike.
 * @param {Track} track
 * @returns {boolean}
 * @example
 * if (isVehicle(track)) count++;
 */
export function isVehicle(track) {
  return VEHICLES.includes(track.kind);
}

/**
 * Whether a track went over a line with this picture. Returns null when it did not. Otherwise
 * `direction` is 1 for a move to the right side of the line (seen from its first point towards its
 * second, the side of the arrow in the editor) and -1 for the other way, and `time` is the moment
 * of the crossing in milliseconds since 1970: it lies between the two pictures, where the way of
 * the track met the line.
 * @param {Track} track
 * @param {number[][]} line Two points, the value of a "line" input.
 * @returns {{ direction: 1 | -1, time: number } | null}
 * @example
 * const hit = crossing(track, settings.gate);
 * if (hit) log.info(track.id + " crossed at " + new Date(hit.time).toISOString());
 */
export function crossing(track, line) {
  const hit = crossed(line, track.previous, track);
  if (!hit || !track.previous) return null;
  return { direction: hit.direction, time: track.previous.time + hit.at * (track.time - track.previous.time) };
}

/** @type {WeakMap<Track, Map<number[][], number>>} The moment each track crossed each line, for `speed`. */
const crossings = new WeakMap();

/**
 * The speed of a track between two lines, in km/h: the distance between the lines over the time
 * from one crossing to the other, in either direction. Call it for every track of every frame. It
 * returns null until the track has crossed both lines, then the speed, once.
 * The result is as exact as the distance and the pace of the camera's analytics: an estimate.
 * @param {Track} track
 * @param {number[][]} first A line across the way, the value of a "line" input.
 * @param {number[][]} second The other line.
 * @param {number} meters The distance between the two lines on the ground, in metres.
 * @returns {number | null}
 * @example
 * const kmh = speed(track, settings.first, settings.second, settings.distance);
 * if (kmh) log.info(track.kind + " at " + Math.round(kmh) + " km/h");
 */
export function speed(track, first, second, meters) {
  let times = crossings.get(track);
  if (!times) crossings.set(track, (times = new Map()));
  if (times.size === 2) return null;
  for (const line of [first, second]) {
    const hit = times.has(line) ? null : crossing(track, line);
    if (hit) times.set(line, hit.time);
  }
  const a = times.get(first);
  const b = times.get(second);
  if (a === undefined || b === undefined) return null;
  const seconds = Math.abs(b - a) / 1000;
  return seconds > 0.02 ? (meters / seconds) * 3.6 : null;
}

/**
 * Starts reading what the camera sees. Returns the scene and null, or null and the error (the
 * camera has no data hub or no scene description).
 *
 * `scene.next(ms)` waits up to `ms` milliseconds (500 without it) for the next picture and returns
 * `[frame, null]`, `[null, null]` when none came in that time, or `[null, err]`. Call it in a loop,
 * with a short wait, so Stop works at once. `scene.tracks` is the register: every track that is
 * followed right now, by id. `scene.close()` ends the reading; the end of the script does it too.
 * @param {{ anchor?: "bottom" | "centre", topic?: string }} [options] `anchor`: which point of the box is the place of a track, the middle of its lower edge ("bottom", the default) or its middle ("centre"). `topic`: another topic of the data hub with the same kind of description, for a test.
 * @returns {[Scene, null] | [null, Err]}
 * @example
 * const [scene, err] = watch();
 * if (err) throw new Error(err.message);
 * const [frame] = scene.next();
 * if (frame) log.info(frame.tracks.length + " objects");
 */
export function watch(options) {
  const anchor = options?.anchor === "centre" ? "centre" : "bottom";
  const [sub, err] = datahub.subscribe(options?.topic ?? TOPIC);
  if (err) return [null, err];
  /** @type {Map<string, Track>} */
  const tracks = new Map();

  /**
   * Brings the register up to date with one description.
   * @param {any} frame
   * @param {number} fallback The time of the message, for a description without one.
   * @returns {Frame}
   */
  function take(frame, fallback) {
    const frameTime = Date.parse(frame.timestamp ?? "") || fallback;
    /** @type {Track[]} */
    const seen = [];
    /** @type {Track[]} */
    const gone = [];
    const list = frame.observations ?? frame.objects ?? frame.detections ?? [];
    for (const o of Array.isArray(list) ? list : []) {
      const box = boxOf(o);
      const id = o && (o.track_id ?? o.trackId ?? o.object_id ?? o.id);
      if (!box || id === undefined || id === null) continue;
      const time = Date.parse(o.timestamp ?? "") || frameTime;
      const x = (box.left + box.right) / 2;
      const y = anchor === "centre" ? (box.top + box.bottom) / 2 : box.bottom;
      const type = o.class ?? o.classification ?? {};
      const kind = String((typeof type === "string" ? type : type.type) ?? o.type ?? "");
      const score = num(typeof type === "object" ? type.score : null) ?? 0;
      let track = tracks.get(String(id));
      if (track) {
        // The same picture described twice must not look like a move in no time.
        if (time > track.time) track.previous = { x: track.x, y: track.y, time: track.time };
        if (kind) track.kind = kind;
        Object.assign(track, { score: score || track.score, box, x, y, time });
      } else {
        track = { id: String(id), kind, score, box, x, y, time, previous: null, since: time, data: {} };
        tracks.set(track.id, track);
      }
      seen.push(track);
    }
    const drop = (/** @type {Track | undefined} */ track) => {
      if (track && tracks.delete(track.id)) gone.push(track);
    };
    for (const op of Array.isArray(frame.operations) ? frame.operations : []) {
      if (op && /delete/i.test(String(op.type ?? ""))) drop(tracks.get(String(op.id ?? op.track_id)));
    }
    for (const track of [...tracks.values()]) if (frameTime - track.time > FORGET_AFTER) drop(track);
    // Too many at once: the ones not seen for the longest time go first.
    if (tracks.size > MAX_TRACKS) {
      const oldest = [...tracks.values()].sort((a, b) => a.time - b.time);
      for (const track of oldest.slice(0, tracks.size - MAX_TRACKS)) drop(track);
    }
    return { time: frameTime, tracks: seen, gone };
  }

  return [
    {
      tracks,
      next(ms) {
        const [message, waitErr] = datahub.wait(sub, ms ?? 500);
        if (waitErr) return [null, waitErr];
        const frame = message ? read(message.data) : null;
        return frame && message ? [take(frame, message.time), null] : [null, null];
      },
      close() {
        datahub.unsubscribe(sub);
        tracks.clear();
      },
    },
    null,
  ];
}

/**
 * The text of a description with the given objects, as the camera would send it: for trying a
 * script without anything in front of the camera. Publish it to a topic of your own with
 * `datahub.publish` and read it with `watch({ topic })`.
 * @param {number} time The moment of the picture, in milliseconds since 1970.
 * @param {{ id: string | number, kind?: string, left: number, top: number, right: number, bottom: number }[]} objects The objects, with their boxes in fractions of the picture.
 * @param {(string | number)[]} [gone] Ids of objects that left the picture.
 * @returns {string}
 * @example
 * datahub.publish(writer, describe(Date.now(), [{ id: 1, kind: "Car", left: 0.4, top: 0.5, right: 0.5, bottom: 0.6 }]));
 */
export function describe(time, objects, gone) {
  const stamp = new Date(time).toISOString();
  return JSON.stringify({
    frame: {
      timestamp: stamp,
      observations: objects.map((o) => ({ track_id: String(o.id), timestamp: stamp, bounding_box: { left: o.left, top: o.top, right: o.right, bottom: o.bottom }, class: { type: o.kind ?? "", score: 0.9 } })),
      operations: (gone ?? []).map((id) => ({ type: "DeleteOperation", id: String(id) })),
    },
  });
}

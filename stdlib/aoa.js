// std/aoa: AXIS Object Analytics without building its requests by hand. The scenarios set up in
// the app, how many objects are in an area right now, and the counts of a counting line.
//
//   import { occupancy } from "std/aoa";
//   const [now, err] = occupancy("Gate");
//   if (err) log.error(err.message);
//   else log.info(now.human + " people at the gate");
//
// A scenario is named by its id or by its name, as the app shows it. `occupancy` needs a scenario
// of the type "Occupancy in area", `counts` one of the type "Crossline counting". The scenarios
// themselves are made in the app (Apps, AXIS Object Analytics, Open), not here.
//
// Every function is Go style: `[value, err]`, or only `err` when there is no value. The codes of
// an err are those of "std/vapix": 8 when the camera has no Object Analytics or it is not
// running, 9 when there is no such scenario, 1000 and up for the app's own errors (2004: the
// scenario is of the wrong type). Each function takes a device of "std/vapix" as its last
// argument, to ask the Object Analytics of another camera.
import { call } from "std/vapix";

/** @typedef {{ code: number, message: string }} Err */

/** @typedef {import("std/vapix").Device} Device */

/**
 * A scenario of the app. `type` is "occupancyInArea", "crosslinecounting", "motion", "fence",
 * "tailgating" and so on. `classes` are the object classes it looks for, such as "human" and "vehicle".
 * @typedef {{ id: number, name: string, type: string, classes: string[] }} Scenario
 */

/**
 * Objects by class. A class the scenario does not look for is 0. `bike` is motorcycles and bicycles.
 * @typedef {{ total: number, human: number, car: number, bus: number, truck: number, bike: number, otherVehicle: number }} Objects
 */

const PATH = "/local/objectanalytics/control.cgi";
const CLASSES = /** @type {const} */ (["human", "car", "bus", "truck", "bike", "otherVehicle"]);

/** The scenario ids by name, as last read, for this camera and for each other device. */
const names = new Map();

/**
 * One request to the app.
 * @param {string} method
 * @param {object | null} params
 * @param {Device} [device]
 * @returns {[any, null] | [null, Err]}
 */
function ask(method, params, device) {
  const [data, err] = (device ? device.call : call)(PATH, method, params, "1.2");
  if (err && (err.code === 404 || err.code === 503)) return [null, { code: 8, message: "AXIS Object Analytics is not installed on this camera, or it is not running" }];
  return err ? [null, err] : [data, null];
}

/**
 * Lists the scenarios set up in AXIS Object Analytics.
 * @param {Device} [device] Another camera, from `device` of "std/vapix". This camera when left out.
 * @returns {[Scenario[], null] | [null, Err]} The scenarios.
 * @example
 * const [list, err] = scenarios();
 * if (!err) for (const s of list) log.info(s.id, s.name, s.type);
 */
export function scenarios(device) {
  const [data, err] = ask("getConfiguration", null, device);
  if (err) return [null, err];
  /** @type {any[]} */
  const items = ((data && Array.isArray(data.scenarios) && data.scenarios) || []).filter((item) => item && typeof item === "object");
  /** @type {Scenario[]} */
  const list = items.map((item) => ({
    id: Number(item.id),
    name: String(item.name || ""),
    type: String(item.type || ""),
    classes: (Array.isArray(item.objectClassifications) ? item.objectClassifications : []).map((/** @type {any} */ c) => String((c && c.type) || "")).filter((/** @type {string} */ c) => c !== ""),
  }));
  names.set(device, new Map(list.map((s) => [s.name, s.id])));
  return [list, null];
}

/**
 * The id of a scenario given by id or by name. The names are read once and again when one is not found.
 * @param {number | string} scenario
 * @param {Device} [device]
 * @returns {[number, null] | [null, Err]}
 */
function idOf(scenario, device) {
  if (typeof scenario === "number" && Number.isInteger(scenario)) return [scenario, null];
  if (typeof scenario !== "string") throw new TypeError("scenario must be the id or the name of a scenario");
  let known = names.get(device);
  if (!known || !known.has(scenario)) {
    const [, err] = scenarios(device);
    if (err) return [null, err];
    known = names.get(device);
  }
  const id = known.get(scenario);
  if (id === undefined) return [null, { code: 9, message: 'There is no scenario named "' + scenario + '" in AXIS Object Analytics (it has: ' + ([...known.keys()].join(", ") || "none") + ")" }];
  return [id, null];
}

/**
 * The numbers of an answer by class. `prefix` is what the app puts before a class ("total" in counts).
 * @param {any} data
 * @param {string} prefix
 * @returns {Objects}
 */
function objects(data, prefix) {
  /** @param {string} key */
  const of = (key) => {
    const name = prefix ? prefix + key[0].toUpperCase() + key.slice(1) : key;
    return typeof data[name] === "number" ? data[name] : 0;
  };
  const out = { total: typeof data.total === "number" ? data.total : 0, human: 0, car: 0, bus: 0, truck: 0, bike: 0, otherVehicle: 0 };
  for (const key of CLASSES) out[key] = of(key);
  return out;
}

/**
 * Reads how many objects are in the area of an "Occupancy in area" scenario right now.
 * @param {number | string} scenario The id or the name of the scenario.
 * @param {Device} [device] Another camera, from `device` of "std/vapix". This camera when left out.
 * @returns {[Objects & { time: string }, null] | [null, Err]} The objects in the area by class, and the camera's time of the reading. A scenario of another type: err code 2004.
 * @example
 * const [now, err] = occupancy("Gate");
 * if (!err) log.info(now.total + " in the area, " + now.human + " of them people");
 */
export function occupancy(scenario, device) {
  const [id, missing] = idOf(scenario, device);
  if (missing) return [null, missing];
  const [data, err] = ask("getOccupancy", { scenario: id }, device);
  if (err) return [null, err];
  return [{ ...objects(data, ""), time: String(data.timestamp || "") }, null];
}

/**
 * Reads the counts of a "Crossline counting" scenario: the objects that crossed its line since the last reset.
 * @param {number | string} scenario The id or the name of the scenario.
 * @param {Device} [device] Another camera, from `device` of "std/vapix". This camera when left out.
 * @returns {[Objects & { since: string, time: string }, null] | [null, Err]} The counts by class, the time of the last reset and the camera's time of the reading. A scenario of another type: err code 2004.
 * @example
 * const [count, err] = counts("Entrance");
 * if (!err) log.info(count.human + " people and " + count.car + " cars since " + count.since);
 */
export function counts(scenario, device) {
  const [id, missing] = idOf(scenario, device);
  if (missing) return [null, missing];
  const [data, err] = ask("getAccumulatedCounts", { scenario: id }, device);
  if (err) return [null, err];
  return [{ ...objects(data, "total"), since: String(data.resetTime || ""), time: String(data.timestamp || "") }, null];
}

/**
 * Sets the counts of a "Crossline counting" scenario back to zero.
 * @param {number | string} scenario The id or the name of the scenario.
 * @param {Device} [device] Another camera, from `device` of "std/vapix". This camera when left out.
 * @returns {Err | null} null when the counts were reset.
 * @example
 * const err = resetCounts("Entrance");
 * if (err) log.error(err.message);
 */
export function resetCounts(scenario, device) {
  const [id, missing] = idOf(scenario, device);
  if (missing) return missing;
  const [, err] = ask("resetAccumulatedCounts", { scenario: id }, device);
  return err;
}

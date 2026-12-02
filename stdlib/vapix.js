// std/vapix: the camera's VAPIX API with less typing. A request builder for the JSON APIs, and
// ready calls for parameters, device information, I/O ports, virtual inputs, PTZ and audio clips.
//
//   import { call, deviceInfo, params, ptz } from "std/vapix";
//   const [info, err] = deviceInfo();
//   if (err) log.error(err.message);
//   else log.info(info.model, info.serial, info.firmware);
//
// Everything is built on the `vapix` package: the requests go to this camera only, as an
// administrator. Every function is Go style: `[value, err]`, or only `err` when there is no value.
//
// The codes of an err:
//   1 to 6     No answer came (the codes of the `vapix` package).
//   7          The camera's answer could not be understood.
//   8          This camera does not have the feature (no PTZ, no audio output).
//   9          The camera refused the request; the message is the camera's own text.
//   10 to 99   The error code of an XML API (virtual inputs).
//   100 to 599 The HTTP status, when the camera answered with an error status such as 404.
//   1000 on    The error code of a JSON API, with the API's own message.
//
// AXIS OS blocks a client that asks for the same address about five times in 30 seconds. Do not
// call one function in a fast loop: wait a few seconds between rounds.

/** @typedef {{ code: number, message: string }} Err */

/**
 * Basic facts about the camera.
 * @typedef {{ model: string, name: string, shortName: string, type: string, brand: string, serial: string, firmware: string, buildDate: string, hardwareId: string, architecture: string, soc: string }} DeviceInfo
 */

/**
 * An I/O port. `port` is its id ("0" is the port labelled 1). `state` is the electrical state now,
 * `normalState` the state when idle; `active` is true when the two differ.
 * @typedef {{ port: string, name: string, usage: string, direction: "input" | "output", state: "open" | "closed", normalState: "open" | "closed", active: boolean, configurable: boolean }} Port
 */

/**
 * Where a PTZ camera looks: pan and tilt in degrees, zoom from 1 (wide) to 9999 (tele). A value
 * the camera does not report (a camera with zoom only, for example) is null.
 * @typedef {{ pan: number | null, tilt: number | null, zoom: number | null }} Position
 */

/** @typedef {{ no: number, name: string }} Preset */

/** @typedef {{ id: number, name: string, location: string, type: string }} Clip */

const JSON_TYPE = "application/json";

/**
 * @param {unknown} value
 * @param {string} what
 * @returns {string}
 */
function str(value, what) {
  if (typeof value !== "string") throw new TypeError(what + " must be text");
  return value;
}

/**
 * @param {unknown} value
 * @param {string} what
 * @returns {number}
 */
function int(value, what) {
  if (typeof value !== "number" || !Number.isInteger(value)) throw new TypeError(what + " must be a whole number");
  return value;
}

/**
 * The err for an answer with an error status.
 * @param {vapix.Response} res
 * @returns {Err}
 */
function statusErr(res) {
  const plain = res.contentType.startsWith("text/plain") ? res.body.trim().split(/\r?\n/)[0].slice(0, 200) : "";
  return { code: res.status, message: "The camera answered " + res.status + (plain ? ": " + plain : "") };
}

/**
 * A GET whose answer must be status 200 or 204.
 * @param {string} path
 * @returns {[string, null] | [null, Err]} The body.
 */
function get(path) {
  const [res, err] = vapix.get(path);
  if (err) return [null, err];
  if (res.status !== 200 && res.status !== 204) return [null, statusErr(res)];
  return [res.body, null];
}

/**
 * Calls a method of one of the camera's JSON APIs.
 *
 * Most newer VAPIX APIs take the same request, `{ apiVersion, context, method, params }`, and
 * answer with `data` or with `error`. This sends the request and unwraps the answer.
 * @param {string} path The API's address, for example "/axis-cgi/basicdeviceinfo.cgi".
 * @param {string} method The method, for example "getAllProperties".
 * @param {object | null} [params] The method's parameters. Leave out when it has none.
 * @param {string} [apiVersion] The API version to ask for. "1.0" when left out. Pass "" to send none, as "getSupportedVersions" wants.
 * @returns {[any, null] | [null, Err]} The `data` of the answer ({} when it has none). The err has the API's own code and message, or the HTTP status when the camera answered without them.
 * @example
 * const [data, err] = call("/axis-cgi/basicdeviceinfo.cgi", "getProperties", { propertyList: ["ProdNbr"] });
 * if (!err) log.info(data.propertyList.ProdNbr);
 */
export function call(path, method, params, apiVersion) {
  str(path, "path");
  str(method, "method");
  if (params !== undefined && params !== null && typeof params !== "object") throw new TypeError("params must be an object");
  if (apiVersion !== undefined) str(apiVersion, "apiVersion");
  /** @type {Record<string, unknown>} */
  const request = {};
  if (apiVersion !== "") request.apiVersion = apiVersion || "1.0";
  request.context = "std/vapix";
  request.method = method;
  if (params) request.params = params;
  const [res, err] = vapix.post(path, JSON.stringify(request), JSON_TYPE);
  if (err) return [null, err];
  /** @type {any} */
  let answer = null;
  try {
    answer = JSON.parse(res.body);
  } catch (e) {
    answer = null;
  }
  if (answer === null || typeof answer !== "object") {
    if (res.status !== 200) return [null, statusErr(res)];
    return [null, { code: 7, message: "The answer of " + path + " is not JSON" }];
  }
  if (answer.error) {
    return [null, { code: Number(answer.error.code) || (res.status === 200 ? 9 : res.status), message: String(answer.error.message || "The camera reported an error") }];
  }
  if (res.status !== 200) return [null, statusErr(res)];
  return [answer.data === undefined || answer.data === null ? {} : answer.data, null];
}

/**
 * Lists a group of parameters with one request.
 * @param {string} group The group, or one parameter, with or without "root." in front: "Brand", "root.Brand", "Network.Bonjour.FriendlyName". Several are separated by commas, and * stands for any name: "Brand,Properties.PTZ", "ImageSource.*.Name".
 * @returns {[Record<string, string>, null] | [null, Err]} The values by full name, always with "root." in front, as the `param` package names them.
 * @example
 * const [brand, err] = params("Brand");
 * if (!err) log.info(brand["root.Brand.ProdNbr"]);
 */
export function params(group) {
  const groups = str(group, "group").split(",").map((g) => g.trim()).filter((g) => g !== "");
  if (!groups.length) throw new TypeError("group must name a parameter group");
  const query = groups.map((g) => encodeURIComponent(g === "root" || g.startsWith("root.") ? g : "root." + g)).join(",");
  const [body, err] = get("/axis-cgi/param.cgi?action=list&group=" + query);
  if (err) return [null, err];
  /** @type {Record<string, string>} */
  const values = Object.create(null);
  for (const line of body.split(/\r?\n/)) {
    if (line.startsWith("# ")) return [null, { code: 9, message: line.slice(2).replace(/^Error: /, "") }];
    const eq = line.indexOf("=");
    if (eq > 0) values[line.slice(0, eq)] = line.slice(eq + 1);
  }
  return [values, null];
}

/**
 * Writes a parameter of the device.
 * @param {string} name The parameter, with or without "root." in front, for example "Network.Bonjour.FriendlyName".
 * @param {string | number | boolean} value The new value. It is sent as text.
 * @returns {Err | null} null when the camera took the value.
 * @example
 * const err = setParam("Network.Bonjour.FriendlyName", "Camera at the door");
 * if (err) log.error(err.message);
 */
export function setParam(name, value) {
  str(name, "name");
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") throw new TypeError("value must be text, a number or true/false");
  const [body, err] = get("/axis-cgi/param.cgi?action=update&" + encodeURIComponent(name) + "=" + encodeURIComponent(String(value)));
  if (err) return err;
  const answer = body.trim();
  if (answer === "OK") return null;
  return { code: 9, message: answer.replace(/^# (Error: )?/, "") || "The camera did not take the value" };
}

/**
 * Reads the camera's basic device information: model, serial number, firmware version and more.
 * @returns {[DeviceInfo, null] | [null, Err]}
 * @example
 * const [info, err] = deviceInfo();
 * if (!err) log.info(info.name + ", serial " + info.serial + ", AXIS OS " + info.firmware);
 */
export function deviceInfo() {
  const [data, err] = call("/axis-cgi/basicdeviceinfo.cgi", "getAllProperties");
  if (err) return [null, err];
  const p = (data && data.propertyList) || {};
  /** @param {string} key */
  const of = (key) => (p[key] === undefined || p[key] === null ? "" : String(p[key]));
  return [
    {
      model: of("ProdNbr"),
      name: of("ProdFullName"),
      shortName: of("ProdShortName"),
      type: of("ProdType"),
      brand: of("Brand"),
      serial: of("SerialNumber"),
      firmware: of("Version"),
      buildDate: of("BuildDate"),
      hardwareId: of("HardwareID"),
      architecture: of("Architecture"),
      soc: of("Soc"),
    },
    null,
  ];
}

/**
 * Switches a virtual input on or off. Virtual inputs are switches without hardware: rules on the
 * camera (events and actions) can react to them.
 * @param {number} port The input, 1 to 64 on most cameras.
 * @param {boolean} active true switches it on, false off.
 * @returns {[boolean, null] | [null, Err]} true when the state changed, false when the input was in that state already.
 * @example
 * const [changed, err] = virtualInput(1, true);
 * if (err) log.error(err.message);
 */
export function virtualInput(port, active) {
  int(port, "port");
  if (typeof active !== "boolean") throw new TypeError("active must be true or false");
  const [body, err] = get("/axis-cgi/virtualinput/" + (active ? "activate" : "deactivate") + ".cgi?schemaversion=1&port=" + port);
  if (err) return [null, err];
  const changed = /<StateChanged>\s*(true|false)\s*<\/StateChanged>/.exec(body);
  if (changed) return [changed[1] === "true", null];
  const code = /<ErrorCode>\s*(\d+)\s*<\/ErrorCode>/.exec(body);
  // Trimmed afterwards: a lazy match between two \s* takes very long on a long run of spaces.
  const text = /<ErrorDescription>([^<]*)<\/ErrorDescription>/.exec(body);
  if (code) return [null, { code: Number(code[1]), message: (text && text[1].trim()) || "The camera reported error " + code[1] }];
  return [null, { code: 7, message: "The answer of the virtual input request could not be read" }];
}

/**
 * Lists the camera's I/O ports with their direction and state.
 * @returns {[Port[], null] | [null, Err]} The ports.
 * @example
 * const [list, err] = ports();
 * if (!err) for (const p of list) log.info(p.port, p.name, p.direction, p.active ? "active" : "idle");
 */
export function ports() {
  const [data, err] = call("/axis-cgi/io/portmanagement.cgi", "getPorts");
  if (err) return [null, err];
  /** @type {any[]} */
  const items = ((data && Array.isArray(data.items) && data.items) || []).filter((item) => item && typeof item === "object");
  return [
    items.map((item) => ({
      port: String(item.port),
      name: String(item.name || ""),
      usage: String(item.usage || ""),
      direction: item.direction === "output" ? "output" : "input",
      state: item.state === "closed" ? "closed" : "open",
      normalState: item.normalState === "closed" ? "closed" : "open",
      active: item.state !== item.normalState,
      configurable: item.configurable === true,
    })),
    null,
  ];
}

/**
 * Switches an output port. Active is the opposite of the port's normal state: a port that is
 * normally open is closed while it is active.
 * @param {string | number} port The port's id as `ports` lists it: 0 is the port labelled 1.
 * @param {boolean} active true makes the output active, false puts it back to normal.
 * @returns {Err | null} null when the port was switched. An input cannot be switched: err.
 * @example
 * const err = setPort(1, true);
 * if (err) log.error(err.message);
 */
export function setPort(port, active) {
  if (typeof port !== "string" && typeof port !== "number") throw new TypeError("port must be a port id");
  if (typeof active !== "boolean") throw new TypeError("active must be true or false");
  const id = String(port);
  const [list, err] = ports();
  if (err) return err;
  const found = list.find((p) => p.port === id);
  if (!found) return { code: 9, message: "There is no port " + id };
  if (found.direction !== "output") return { code: 9, message: "Port " + id + " is an input and cannot be switched" };
  const idle = found.normalState;
  const state = active ? (idle === "open" ? "closed" : "open") : idle;
  const [, failed] = call("/axis-cgi/io/portmanagement.cgi", "setPorts", { ports: [{ port: id, state }] });
  return failed;
}

/** True once the camera said that it has an audio output, so that it is asked only once. */
let audioOut = false;
/** @type {boolean | null} What the camera's properties say about PTZ. null: not asked yet. */
let hasPtz = null;

/**
 * Why PTZ does not work: the camera has none, or it is turned off.
 * @returns {Err}
 */
function noPtz() {
  if (hasPtz === null) {
    const [props, err] = params("Properties.PTZ.PTZ");
    if (props) hasPtz = props["root.Properties.PTZ.PTZ"] === "yes";
    else if (err.code === 9) hasPtz = false;
  }
  if (hasPtz) return { code: 8, message: "PTZ is turned off on this camera" };
  return { code: 8, message: "This camera has no PTZ" };
}

/**
 * One request to the PTZ control.
 * @param {string} query
 * @param {number} [camera]
 * @returns {[string, null] | [null, Err]} The body of the answer.
 */
function ptzGet(query, camera) {
  if (camera !== undefined) query += "&camera=" + int(camera, "camera");
  const [res, err] = vapix.get("/axis-cgi/com/ptz.cgi?" + query);
  if (err) return [null, err];
  const body = res.body.trim();
  if (res.status === 404 || /^PTZ disabled/i.test(body)) return [null, noPtz()];
  if (res.status !== 200 && res.status !== 204) return [null, statusErr(res)];
  if (body.startsWith("Error:")) return [null, { code: 9, message: body.slice(6).split(/\r?\n/).map((line) => line.trim()).filter((line) => line).join(" ") || "The camera refused the PTZ request" }];
  return [body, null];
}

/** Pan, tilt and zoom. Every call gives a clear err on a camera without PTZ, or with PTZ turned off. */
export const ptz = {
  /**
   * Reads where the camera looks.
   * @param {number} [camera] The video channel, 1 when left out.
   * @returns {[Position, null] | [null, Err]}
   * @example
   * const [pos, err] = ptz.position();
   * if (err) log.warn(err.message);
   * else log.info("pan", pos.pan, "tilt", pos.tilt, "zoom", pos.zoom);
   */
  position(camera) {
    const [body, err] = ptzGet("query=position", camera);
    if (err) return [null, err];
    /** @param {string} key */
    const read = (key) => {
      const m = new RegExp("^" + key + "=(-?[0-9.]+)", "m").exec(body);
      return m ? Number(m[1]) : null;
    };
    const position = { pan: read("pan"), tilt: read("tilt"), zoom: read("zoom") };
    // A camera without PTZ answers with nothing at all.
    if (position.pan === null && position.tilt === null && position.zoom === null) return [null, noPtz()];
    return [position, null];
  },

  /**
   * Moves the camera to an absolute position. Give only what should change. The call returns when
   * the camera has taken the command, not when the move is done.
   * @param {{ pan?: number, tilt?: number, zoom?: number, speed?: number }} to pan and tilt in degrees (-180 to 180), zoom 1 to 9999, speed 1 to 100.
   * @param {number} [camera] The video channel, 1 when left out.
   * @returns {Err | null} null when the camera took the command.
   * @example
   * const err = ptz.move({ pan: 90, tilt: -20, zoom: 1 });
   * if (err) log.warn(err.message);
   */
  move(to, camera) {
    if (to === null || typeof to !== "object") throw new TypeError("to must be an object such as { pan: 90 }");
    const parts = [];
    for (const key of /** @type {const} */ (["pan", "tilt", "zoom", "speed"])) {
      const value = to[key];
      if (value === undefined) continue;
      if (typeof value !== "number" || !Number.isFinite(value)) throw new TypeError(key + " must be a number");
      parts.push(key + "=" + value);
    }
    if (!parts.length || (parts.length === 1 && to.speed !== undefined)) throw new TypeError("to needs pan, tilt or zoom");
    const [, err] = ptzGet(parts.join("&"), camera);
    return err;
  },

  /**
   * Moves the camera to a preset position.
   * @param {string | number} preset The preset's name, or its number as `ptz.presets` lists it.
   * @param {number} [camera] The video channel, 1 when left out.
   * @returns {Err | null} null when the camera took the command.
   * @example
   * const err = ptz.goto("Home");
   * if (err) log.warn(err.message);
   */
  goto(preset, camera) {
    if (typeof preset !== "string" && typeof preset !== "number") throw new TypeError("preset must be a name or a number");
    const query = typeof preset === "number" ? "gotoserverpresetno=" + int(preset, "preset") : "gotoserverpresetname=" + encodeURIComponent(preset);
    const [, err] = ptzGet(query, camera);
    return err;
  },

  /**
   * Lists the preset positions.
   * @param {number} [camera] The video channel, 1 when left out.
   * @returns {[Preset[], null] | [null, Err]}
   * @example
   * const [list, err] = ptz.presets();
   * if (!err) for (const p of list) log.info(p.no, p.name);
   */
  presets(camera) {
    const [body, err] = ptzGet("query=presetposcam", camera);
    if (err) return [null, err];
    /** @type {Preset[]} */
    const list = [];
    for (const line of body.split(/\r?\n/)) {
      const m = /^presetposno(\d+)=(.*)$/.exec(line.trim());
      if (m) list.push({ no: Number(m[1]), name: m[2] });
    }
    return [list, null];
  },
};

/**
 * Lists the audio clips stored on the camera.
 * @returns {[Clip[], null] | [null, Err]} The clips; `id` is what `playClip` takes.
 * @example
 * const [list, err] = clips();
 * if (!err) for (const c of list) log.info(c.id, c.name);
 */
export function clips() {
  const [values, err] = params("MediaClip");
  if (err) return [null, err.code === 9 ? { code: 8, message: "This camera has no audio clips" } : err];
  /** @type {Map<number, Clip>} */
  const byId = new Map();
  for (const key of Object.keys(values)) {
    const m = /^root\.MediaClip\.M(\d+)\.(Name|Location|Type)$/.exec(key);
    if (!m) continue;
    const id = Number(m[1]);
    const clip = byId.get(id) || { id, name: "", location: "", type: "" };
    if (m[2] === "Name") clip.name = values[key];
    else if (m[2] === "Location") clip.location = values[key];
    else clip.type = values[key];
    byId.set(id, clip);
  }
  return [[...byId.values()].sort((a, b) => a.id - b.id), null];
}

/**
 * Checks once that the camera can play audio.
 * @returns {Err | null}
 */
function needAudioOut() {
  if (audioOut) return null;
  const [values, err] = params("Properties.Audio");
  if (err && err.code !== 9) return err;
  const has = !!values && Object.keys(values).some((key) => /\.Source\.A\d+\.Output$/.test(key) && values[key] === "yes");
  if (!has) return { code: 8, message: "This camera has no audio output" };
  audioOut = true;
  return null;
}

/**
 * Plays an audio clip on the camera's audio output. The call returns when the clip has started.
 * @param {number} id The clip's id as `clips` lists it.
 * @returns {Err | null} null when the clip plays. On a camera without audio output: err.
 * @example
 * const err = playClip(9);
 * if (err) log.warn(err.message);
 */
export function playClip(id) {
  int(id, "id");
  const missing = needAudioOut();
  if (missing) return missing;
  const [res, err] = vapix.get("/axis-cgi/mediaclip.cgi?action=play&clip=" + id);
  if (err) return err;
  const body = res.body.trim();
  if (res.status === 200 && body.startsWith("OK")) return null;
  if (res.status === 200 || res.status === 400) return { code: 9, message: body.split(/\r?\n/)[0].slice(0, 200) || "The camera did not play the clip" };
  return statusErr(res);
}

/**
 * Stops the clip that is playing.
 * @returns {Err | null} null when the camera took the command.
 * @example
 * const err = stopClip();
 */
export function stopClip() {
  const [body, err] = get("/axis-cgi/mediaclip.cgi?action=stop");
  if (err) return err;
  return body.trim().startsWith("OK") ? null : { code: 9, message: body.trim().split(/\r?\n/)[0].slice(0, 200) || "The camera did not stop the clip" };
}

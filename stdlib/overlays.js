// std/overlays: the camera's own overlays, through its VAPIX overlay API. Texts and pictures that
// the camera burns into the video by itself, the pictures it keeps for that, the dynamic texts
// (#D1 to #D16), the codes a text may hold (%T, #i and so on), and privacy masks.
//
//   import { addText, setText, remove } from "std/overlays";
//   const [id, err] = addText({ text: "Gate 2  %F %T", position: "topLeft", textColor: "white" });
//   if (err) log.error(err.message);
//
// This is not the `overlay` package: that one lets the script paint its own pixels and is gone
// when the script ends. An overlay made here belongs to the camera: it stays after the script
// ends and after a restart, until `remove`. A service that adds one should look with `list`
// first, or it adds another one at every start.
//
// A position is a corner name ("topLeft", "top", "topRight", "bottomLeft", "bottom",
// "bottomRight") or [x, y] with both from -1 to 1: [0, 0] is the middle, [-1, -1] the top left.
// A colour is "black", "white", "red", "transparent" or "semiTransparent".
// A mask is a list of [x, y] corners in fractions of the picture (0 to 1), clockwise, the same
// form an input of type "area" has.
//
// Every function is Go style: `[value, err]`, or only `err` when there is no value. The codes of
// an err are those of "std/vapix", and the overlay API's own codes with 1000 added: 1300 no
// overlay slot is free, 1302 there is no overlay with that id, 1303 to 1321 a value was not
// taken (the message names it). The picture store has 1005 too big, 1006 format not supported,
// 1007 no space, 1010 a picture with that name exists, 1011 to 1014 the picture is in use.
// Each function takes a device of "std/vapix" as its last argument, for another camera.
import { call, request, params } from "std/vapix";
import { utf8 } from "std/encoding";

/** @typedef {{ code: number, message: string }} Err */

/** @typedef {import("std/vapix").Device} Device */

/** @typedef {"top" | "topLeft" | "topRight" | "bottom" | "bottomLeft" | "bottomRight" | [number, number]} Position */

/** @typedef {"black" | "white" | "red" | "transparent" | "semiTransparent"} Color */

/**
 * What a text overlay can be given. `text` may hold codes (see `modifiers`) and "%0A" for a new
 * line, 512 characters at most. `rotation` is -180 to 180 degrees, `fontSize` within what
 * `capabilities` reports. `textOLColor` is the outline. `indicator` is a second, short text
 * beside the first with its own size and colours. `camera` is the view area, 1 when left out.
 * @typedef {{ text?: string, camera?: number, position?: Position, fontSize?: number, rotation?: number, textColor?: Color, textBGColor?: Color, textOLColor?: Color, scrollSpeed?: number, indicator?: string, indicatorSize?: number, indicatorColor?: Color, indicatorBG?: Color, indicatorOL?: Color }} TextOptions
 */

/**
 * A text overlay as the camera reports it. `size` is its width and height in pixels.
 * @typedef {{ identity: number, camera: number, text: string, position: Position, fontSize: number, rotation: number, textColor: Color, textBGColor: Color, textOLColor: Color, scrollSpeed: number, indicator: string, size: [number, number], visible: boolean, zIndex: number }} TextOverlay
 */

/** @typedef {{ identity: number, camera: number, overlayPath: string, position: Position, visible: boolean, zIndex: number }} ImageOverlay */

/** A picture in the camera's store. `scale` tells whether it grows and shrinks with the stream's size. @typedef {{ path: string, scale: boolean }} ImageFile */

/** A privacy mask. `points` is empty while the mask is out of view (a PTZ camera). @typedef {{ id: number, name: string, enabled: boolean, points: [number, number][] }} Mask */

const OVERLAY = "/axis-cgi/dynamicoverlay/dynamicoverlay.cgi";
const IMAGES = "/axis-cgi/manageoverlayimages.cgi";
const MASKS = "/axis-cgi/privacymask.cgi";
const TYPES = /** @type {Record<string, string>} */ ({ png: "image/png", bmp: "image/bmp", jpg: "image/jpeg", jpeg: "image/jpeg", svg: "image/svg+xml" });

/** The size of the largest picture, which mask corners are counted in, per device. */
const sizes = new Map();

/**
 * @param {unknown} value
 * @param {string} what
 * @returns {any}
 */
function object(value, what) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new TypeError(what + " must be an object");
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
 * @param {unknown} value
 * @param {string} what
 * @returns {string}
 */
function str(value, what) {
  if (typeof value !== "string") throw new TypeError(what + " must be text");
  return value;
}

/**
 * The codes of the overlay API (100 to 321) would read as HTTP statuses: they get 1000 added.
 * @param {Err | null} err
 * @returns {Err | null}
 */
function own(err) {
  return err && err.code >= 100 && err.code <= 321 ? { code: err.code + 1000, message: err.message } : err;
}

/**
 * One request to a JSON API of the overlays.
 * @param {string} path
 * @param {string} method
 * @param {object | null} params
 * @param {Device} [device]
 * @returns {[any, null] | [null, Err]}
 */
function ask(path, method, params, device) {
  const [data, err] = (device ? device.call : call)(path, method, params);
  if (!err) return [data, null];
  if (err.code === 404) return [null, { code: 8, message: "This camera does not have this part of the overlay API" }];
  return [null, /** @type {Err} */ (path === OVERLAY ? own(err) : err)];
}

/**
 * A GET that answers with JSON, or with a text that starts with "Error".
 * @param {string} path
 * @param {Device} [device]
 * @returns {[any, null] | [null, Err]} The answer read as JSON, null for an empty one.
 */
function get(path, device) {
  const [res, err] = (device ? device.request : request)(path);
  if (err) return [null, err];
  const body = res.body.trim();
  if (res.status === 404) return [null, { code: 8, message: "This camera does not have this part of the overlay API" }];
  if (res.status !== 200 && res.status !== 204) return [null, { code: res.status, message: "The camera answered " + res.status }];
  if (/^Error/.test(body)) return [null, { code: 9, message: body.replace(/^Error:?\s*/, "").replace(/^\w+:\s*/, "").split(/\r?\n/)[0].slice(0, 200) || "The camera refused the request" }];
  if (body === "") return [null, null];
  try {
    const answer = JSON.parse(body);
    if (answer && answer.error) return [null, { code: Number(answer.error.code) || 9, message: String(answer.error.message || "The camera reported an error") }];
    return [answer, null];
  } catch (e) {
    return [null, { code: 7, message: "The answer of " + path.split("?")[0] + " is not JSON" }];
  }
}

/**
 * What the camera can show: `numAvailableSlots` (how many more overlays fit), `minFontSize`,
 * `maxFontSize`, `maxTextLength`, `maxImageWidth`, `maxImageHeight`, `rotationSupported` and more.
 * @param {Device} [device] Another camera, from `device` of "std/vapix". This camera when left out.
 * @returns {[Record<string, any>, null] | [null, Err]} The capabilities as the camera names them.
 * @example
 * const [can, err] = capabilities();
 * if (!err) log.info(can.numAvailableSlots + " overlays more fit");
 */
export function capabilities(device) {
  return ask(OVERLAY, "getOverlayCapabilities", null, device);
}

/**
 * Lists the camera's text and picture overlays, of all view areas.
 * @param {Device} [device] Another camera, from `device` of "std/vapix". This camera when left out.
 * @returns {[{ texts: TextOverlay[], images: ImageOverlay[] }, null] | [null, Err]} The overlays. `identity` is what `setText`, `setImage` and `remove` take.
 * @example
 * const [all, err] = list();
 * if (!err) for (const t of all.texts) log.info(t.identity, t.text);
 */
export function list(device) {
  const [data, err] = ask(OVERLAY, "list", {}, device);
  if (err) return [null, err];
  return [{ texts: Array.isArray(data.textOverlays) ? data.textOverlays : [], images: Array.isArray(data.imageOverlays) ? data.imageOverlays : [] }, null];
}

/**
 * Adds a text overlay to the video. It stays until `remove`, also after the script ends.
 * @param {TextOptions & { text: string }} options The text and how it looks. Only `text` is needed.
 * @param {Device} [device] Another camera, from `device` of "std/vapix". This camera when left out.
 * @returns {[number, null] | [null, Err]} The identity of the new overlay. No free slot: err code 1300.
 * @example
 * const [id, err] = addText({ text: "Gate 2  %T", position: "topLeft", textColor: "white", textBGColor: "semiTransparent" });
 * if (err) log.error(err.message);
 */
export function addText(options, device) {
  str(object(options, "options").text, "options.text");
  const [data, err] = ask(OVERLAY, "addText", { camera: 1, ...options }, device);
  return err ? [null, err] : [Number(data.identity), null];
}

/**
 * Changes a text overlay: its text, or how and where it is shown. What is left out stays.
 * @param {number} identity The overlay, from `addText` or `list`.
 * @param {TextOptions} options What to change, for example `{ text: "3 people" }`.
 * @param {Device} [device] Another camera, from `device` of "std/vapix". This camera when left out.
 * @returns {Err | null} null when the overlay was changed. No such overlay: err code 1302.
 * @example
 * const err = setText(id, { text: count + " people", textColor: count > 5 ? "red" : "white" });
 * if (err) log.error(err.message);
 */
export function setText(identity, options, device) {
  const [, err] = ask(OVERLAY, "setText", { ...object(options, "options"), identity: int(identity, "identity") }, device);
  return err;
}

/**
 * Adds a picture overlay to the video. The picture is one of the camera's store (`images`).
 * @param {{ overlayPath: string, position?: Position, camera?: number }} options `overlayPath` is the picture's path as `images` and `uploadImage` give it. `camera` is the view area, 1 when left out.
 * @param {Device} [device] Another camera, from `device` of "std/vapix". This camera when left out.
 * @returns {[number, null] | [null, Err]} The identity of the new overlay.
 * @example
 * const [id, err] = addImage({ overlayPath: "/etc/overlays/logo(128x44).ovl", position: "bottomRight" });
 * if (err) log.error(err.message);
 */
export function addImage(options, device) {
  str(object(options, "options").overlayPath, "options.overlayPath");
  const [data, err] = ask(OVERLAY, "addImage", { camera: 1, ...options }, device);
  return err ? [null, err] : [Number(data.identity), null];
}

/**
 * Changes a picture overlay: another picture, or another place.
 * @param {number} identity The overlay, from `addImage` or `list`.
 * @param {{ overlayPath?: string, position?: Position }} options What to change.
 * @param {Device} [device] Another camera, from `device` of "std/vapix". This camera when left out.
 * @returns {Err | null} null when the overlay was changed.
 * @example
 * const err = setImage(id, { position: [0.5, -0.8] });
 * if (err) log.error(err.message);
 */
export function setImage(identity, options, device) {
  const [, err] = ask(OVERLAY, "setImage", { ...object(options, "options"), identity: int(identity, "identity") }, device);
  return err;
}

/**
 * Removes a text or picture overlay from the video.
 * @param {number} identity The overlay, from `addText`, `addImage` or `list`.
 * @param {Device} [device] Another camera, from `device` of "std/vapix". This camera when left out.
 * @returns {Err | null} null when it is gone. No such overlay: err code 1302.
 * @example
 * const err = remove(id);
 * if (err) log.error(err.message);
 */
export function remove(identity, device) {
  const [, err] = ask(OVERLAY, "remove", { identity: int(identity, "identity") }, device);
  return err;
}

/**
 * Lists the codes this camera fills in inside an overlay text, by group: "%T" the time, "%F"
 * the date, "#i" the IP address, "#n" the host name, "#b" the bit rate, "#D1" a dynamic text.
 * @param {Device} [device] Another camera, from `device` of "std/vapix". This camera when left out.
 * @returns {[Record<string, string[]>, null] | [null, Err]} The codes by group ("date", "time", "sysinfo", "vidinfo", "ptzinfo" and so on). A code that takes a number after it ("#D", "#TC") is listed without one.
 * @example
 * const [codes, err] = modifiers();
 * if (!err) log.info("time codes: " + codes.time.join(" "));
 */
export function modifiers(device) {
  const [answer, err] = get("/axis-cgi/overlaymodifiers.cgi", device);
  if (err) return [null, err];
  const groups = (answer && answer.data && answer.data.groups) || {};
  /** @type {Record<string, string[]>} */
  const out = {};
  for (const name of Object.keys(groups)) out[name] = (Array.isArray(groups[name]) ? groups[name] : []).map((/** @type {any} */ m) => String((m && m.mod) || "")).filter((/** @type {string} */ m) => m !== "");
  return [out, null];
}

/**
 * @param {unknown} index
 * @returns {number}
 */
function slot(index) {
  if (int(index, "index") < 1 || /** @type {number} */ (index) > 16) throw new TypeError("index must be 1 to 16");
  return /** @type {number} */ (index);
}

/**
 * Reads one of the camera's 16 dynamic texts. An overlay text shows it where it holds "#D1" to "#D16".
 * @param {number} index Which one, 1 to 16.
 * @param {Device} [device] Another camera, from `device` of "std/vapix". This camera when left out.
 * @returns {[string, null] | [null, Err]} The text, "" when it was never set.
 * @example
 * const [text, err] = dynamicText(1);
 * if (!err) log.info(text);
 */
export function dynamicText(index, device) {
  const [answer, err] = get("/axis-cgi/dynamicoverlay.cgi?action=gettext&text_index=" + slot(index), device);
  if (err) return err.code === 2103 ? ["", null] : [null, err];
  return [String((answer && answer.text) || ""), null];
}

/**
 * Sets one of the camera's 16 dynamic texts. Every overlay text that holds its code ("#D1" for
 * index 1) shows the new text at once: the cheap way to keep a number in the video up to date,
 * also in an overlay the user made in the camera's own pages.
 * @param {number} index Which one, 1 to 16.
 * @param {string} text The text.
 * @param {Device} [device] Another camera, from `device` of "std/vapix". This camera when left out.
 * @returns {Err | null} null when the text was set.
 * @example
 * const err = setDynamicText(1, count + " people inside");
 * if (err) log.error(err.message);
 */
export function setDynamicText(index, text, device) {
  const [, err] = get("/axis-cgi/dynamicoverlay.cgi?action=settext&text_index=" + slot(index) + "&text=" + encodeURIComponent(str(text, "text")), device);
  return err;
}

/**
 * Lists the pictures in the camera's store, which `addImage` can show.
 * @param {Device} [device] Another camera, from `device` of "std/vapix". This camera when left out.
 * @returns {[ImageFile[], null] | [null, Err]} The pictures.
 * @example
 * const [files, err] = images();
 * if (!err) for (const f of files) log.info(f.path);
 */
export function images(device) {
  const [data, err] = ask(IMAGES, "listImages", null, device);
  if (err) return [null, err];
  /** @type {any[]} */
  const files = Array.isArray(data.files) ? data.files : [];
  return [files.map((f) => ({ path: String((f && f.path) || ""), scale: !!(f && f.scaleWithResolution) })), null];
}

/**
 * Lists the picture formats the camera's store takes: "png", "bmp", "jpeg", "svg".
 * @param {Device} [device] Another camera, from `device` of "std/vapix". This camera when left out.
 * @returns {[string[], null] | [null, Err]} The formats.
 * @example
 * const [formats, err] = imageFormats();
 * if (!err) log.info(formats.join(", "));
 */
export function imageFormats(device) {
  const [data, err] = ask(IMAGES, "supportedFormats", null, device);
  return err ? [null, err] : [Array.isArray(data.formats) ? data.formats.map(String) : [], null];
}

/**
 * Puts a picture into the camera's store, where `addImage` can show it. It stays there until `deleteImage`.
 * @param {string} name The file name with its ending, which tells the format: "logo.png", "sign.bmp", "photo.jpg", "mark.svg". Letters, digits, dot, dash and underscore.
 * @param {Uint8Array | string} data The file's content: bytes, or the text of an SVG.
 * @param {{ scale?: boolean, alpha?: string }} [options] `scale: true` lets the picture grow and shrink with the stream's size. `alpha` is a colour to see through, for a format without transparency ("ffffff" for white in a BMP).
 * @param {Device} [device] Another camera, from `device` of "std/vapix". This camera when left out.
 * @returns {[string, null] | [null, Err]} The path of the picture in the store, for `addImage`: the camera gives it a name of its own, such as "/etc/overlays/logo(128x44).ovl". A picture with that name exists: err code 1010.
 * @example
 * const [res] = http.getBytes("https://example.com/logo.png");
 * const [path, err] = uploadImage("logo.png", res.bytes, { scale: true });
 * if (!err) addImage({ overlayPath: path, position: "topRight" });
 */
export function uploadImage(name, data, options, device) {
  if (!/^[A-Za-z0-9_-][A-Za-z0-9._-]*\.[A-Za-z]+$/.test(str(name, "name"))) throw new TypeError('name must be a file name such as "logo.png": letters, digits, dot, dash and underscore');
  const type = TYPES[name.slice(name.lastIndexOf(".") + 1).toLowerCase()];
  if (!type) throw new TypeError("name must end with .png, .bmp, .jpg, .jpeg or .svg");
  const bytes = typeof data === "string" ? utf8.encode(data) : data;
  if (!(bytes instanceof Uint8Array)) throw new TypeError("data must be a Uint8Array or text");
  const given = options === undefined || options === null ? {} : object(options, "options");
  /** @type {Record<string, unknown>} */
  const params = { scaleToResolution: given.scale === true };
  if (given.alpha !== undefined) params.alpha = str(given.alpha, "options.alpha");
  const boundary = "----microservices" + Date.now().toString(36) + Math.random().toString(36).slice(2);
  const head = utf8.encode(
    "--" + boundary + '\r\nContent-Disposition: form-data; name="json"\r\nContent-Type: application/json\r\n\r\n' +
      JSON.stringify({ apiVersion: "1.0", context: "std/overlays", method: "uploadOverlayImage", params }) +
      "\r\n--" + boundary + '\r\nContent-Disposition: form-data; name="image"; filename="' + name + '"\r\nContent-Type: ' + type + "\r\n\r\n",
  );
  const tail = utf8.encode("\r\n--" + boundary + "--\r\n");
  const body = new Uint8Array(head.length + bytes.length + tail.length);
  body.set(head, 0);
  body.set(bytes, head.length);
  body.set(tail, head.length + bytes.length);
  const [res, err] = (device ? device.request : request)("/axis-cgi/uploadoverlayimage.cgi", body, "multipart/form-data; boundary=" + boundary);
  if (err) return [null, err];
  /** @type {any} */
  let answer = null;
  try {
    answer = JSON.parse(res.body);
  } catch (e) {
    answer = null;
  }
  if (answer && answer.error) return [null, { code: Number(answer.error.code) || 9, message: String(answer.error.message || "The camera did not take the picture") }];
  if (res.status !== 200 || !answer || !answer.data || typeof answer.data.path !== "string") return [null, { code: res.status === 200 ? 7 : res.status, message: "The camera answered " + res.status + " to the upload" }];
  return [answer.data.path, null];
}

/**
 * Deletes a picture from the camera's store. A picture that an overlay shows cannot be deleted: err code 1011 to 1014.
 * @param {string} path The picture's path, from `images` or `uploadImage`.
 * @param {Device} [device] Another camera, from `device` of "std/vapix". This camera when left out.
 * @returns {Err | null} null when it is gone.
 * @example
 * const err = deleteImage("/etc/overlays/logo(128x44).ovl");
 * if (err) log.error(err.message);
 */
export function deleteImage(path, device) {
  const [, err] = ask(IMAGES, "deleteImage", { path: str(path, "path") }, device);
  return err;
}

/**
 * Reads which picture of the store is the default one, the one the camera's own pages offer first.
 * @param {Device} [device] Another camera, from `device` of "std/vapix". This camera when left out.
 * @returns {[string, null] | [null, Err]} Its path.
 * @example
 * const [path, err] = defaultImage();
 * if (!err) log.info(path);
 */
export function defaultImage(device) {
  const [data, err] = ask(IMAGES, "getDefaultImage", null, device);
  return err ? [null, err] : [String(data.path || ""), null];
}

/**
 * Makes a picture of the store the default one.
 * @param {string} path The picture's path, from `images` or `uploadImage`.
 * @param {Device} [device] Another camera, from `device` of "std/vapix". This camera when left out.
 * @returns {Err | null} null when it was set.
 * @example
 * const err = setDefaultImage("/etc/overlays/logo(128x44).ovl");
 * if (err) log.error(err.message);
 */
export function setDefaultImage(path, device) {
  const [, err] = ask(IMAGES, "setDefaultImage", { path: str(path, "path") }, device);
  return err;
}

/**
 * The size of the camera's largest picture: mask corners are counted in its pixels.
 * @param {Device} [device]
 * @returns {[[number, number], null] | [null, Err]}
 */
function fullSize(device) {
  const known = sizes.get(device);
  if (known) return [known, null];
  const [values, err] = (device ? device.params : params)("Properties.Image.Resolution");
  if (err) return [null, err];
  /** @type {[number, number]} */
  let best = [0, 0];
  for (const item of String(values["root.Properties.Image.Resolution"] || "").split(",")) {
    const m = /^(\d+)x(\d+)$/.exec(item.trim());
    if (m && Number(m[1]) * Number(m[2]) > best[0] * best[1]) best = [Number(m[1]), Number(m[2])];
  }
  if (!best[0]) return [null, { code: 7, message: "The camera did not tell the size of its picture" }];
  sizes.set(device, best);
  return [best, null];
}

/**
 * Lists the camera's privacy masks: areas of the picture that are covered in every stream and recording.
 * @param {Device} [device] Another camera, from `device` of "std/vapix". This camera when left out.
 * @returns {[Mask[], null] | [null, Err]} The masks, their corners in fractions of the picture. A camera without privacy masks: err code 8.
 * @example
 * const [all, err] = masks();
 * if (!err) for (const m of all) log.info(m.name, m.enabled ? "on" : "off");
 */
export function masks(device) {
  const [size, sizeErr] = fullSize(device);
  if (sizeErr) return [null, sizeErr];
  const [answer, err] = get(MASKS + "?query=listpxjson", device);
  if (err) return [null, err];
  /** @type {any[]} */
  const items = answer && Array.isArray(answer.listpx) ? answer.listpx : [];
  return [
    items.map((m) => ({
      id: Number(m.id),
      name: String(m.name || ""),
      enabled: m.enabled === true,
      points: (Array.isArray(m.position) ? m.position : []).map((/** @type {any} */ p) => /** @type {[number, number]} */ ([Number(p.x) / size[0], Number(p.y) / size[1]])),
    })),
    null,
  ];
}

/**
 * @param {"add" | "update"} action
 * @param {string} name
 * @param {[number, number][]} points
 * @param {Device} [device]
 * @returns {Err | null}
 */
function mask(action, name, points, device) {
  if (str(name, "name") === "" || name.length > 128) throw new TypeError("name must be 1 to 128 characters");
  if (!Array.isArray(points) || points.length < 3 || points.some((p) => !Array.isArray(p) || typeof p[0] !== "number" || typeof p[1] !== "number")) throw new TypeError("points must be three or more [x, y] corners");
  const [size, err] = fullSize(device);
  if (err) return err;
  const px = points.map((p) => Math.round(Math.min(1, Math.max(0, p[0])) * size[0]) + "," + Math.round(Math.min(1, Math.max(0, p[1])) * size[1])).join(":");
  const [, failed] = get(MASKS + "?action=" + action + "&name=" + encodeURIComponent(name) + "&pxpolygon=" + encodeURIComponent(px), device);
  return failed;
}

/**
 * Adds a privacy mask. It covers its area in every stream and recording, and it stays until
 * `removeMask`, also after the script ends. The colour of all masks is the parameter
 * "Image.I0.Overlay.MaskWindows.Color" (`setParam` of "std/vapix").
 * @param {string} name A name for the mask, not in use yet.
 * @param {[number, number][]} points The corners, clockwise, in fractions of the picture (the picture not rotated): the value of an input of type "area". Most cameras take up to 10 corners, some only 4.
 * @param {Device} [device] Another camera, from `device` of "std/vapix". This camera when left out.
 * @returns {Err | null} null when the mask is there. A name that is in use, or too many corners or masks: err code 9.
 * @example
 * const err = addMask("Window", [[0.1, 0.1], [0.4, 0.1], [0.4, 0.5], [0.1, 0.5]]);
 * if (err) log.error(err.message);
 */
export function addMask(name, points, device) {
  return mask("add", name, points, device);
}

/**
 * Moves a privacy mask: gives it new corners.
 * @param {string} name The mask's name.
 * @param {[number, number][]} points The new corners, as in `addMask`.
 * @param {Device} [device] Another camera, from `device` of "std/vapix". This camera when left out.
 * @returns {Err | null} null when the mask was changed.
 * @example
 * const err = setMask("Window", settings.zone);
 * if (err) log.error(err.message);
 */
export function setMask(name, points, device) {
  return mask("update", name, points, device);
}

/**
 * Removes a privacy mask.
 * @param {string} name The mask's name.
 * @param {Device} [device] Another camera, from `device` of "std/vapix". This camera when left out.
 * @returns {Err | null} null when it is gone. No mask of that name: err code 9.
 * @example
 * const err = removeMask("Window");
 * if (err) log.error(err.message);
 */
export function removeMask(name, device) {
  const [, err] = get(MASKS + "?action=remove&name=" + encodeURIComponent(str(name, "name")), device);
  return err;
}

/**
 * Turns all privacy masks on or off at once. The masks themselves stay.
 * @param {boolean} on true shows the masks, false hides them all.
 * @param {Device} [device] Another camera, from `device` of "std/vapix". This camera when left out.
 * @returns {Err | null} null when it was done.
 * @example
 * const err = enableMasks(false);
 * if (err) log.error(err.message);
 */
export function enableMasks(on, device) {
  if (typeof on !== "boolean") throw new TypeError("on must be true or false");
  const [, err] = get(MASKS + "?action=" + (on ? "enable_all" : "disable_all"), device);
  return err;
}

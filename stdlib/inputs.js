// std/inputs: the inputs of a script. Declare them once and the editor shows them as fields in its
// Inputs panel, so a script is adjusted without touching its code.
//
//   import { inputs } from "std/inputs";
//   const settings = inputs({
//     place:    { type: "text",   label: "Place", default: "Vienna", required: true },
//     refresh:  { type: "int",    label: "Refresh", default: 15, min: 1, max: 120, unit: "min" },
//     side:     { type: "select", label: "Side", default: "left", options: ["left", "right"] },
//     position: { type: "corner", label: "Position", default: "top right" },
//     widget:   { type: "bool",   label: "Show the widget", default: true, group: "Widget" },
//     accent:   { type: "color",  label: "Accent", default: "#ffcc33", group: "Widget" },
//   });
//   log.info(settings.place, settings.refresh);
//
// The types: "text", "int", "float", "bool", "select", "corner", "color", "password", "url", "time",
// "line" and "area".
// "corner" is a select with the four corners of the picture: "top left", "top right", "bottom left"
// and "bottom right", for the place of a widget.
// The rules a type takes, all of them optional except `options`:
//   text             required, maxLength, pattern (a regular expression the whole text must match)
//   int, float       min, max, unit (shown beside the field), step
//   select           options: a list of texts, or of { value: "..", label: ".." }
//   color            alpha: true also allows "#rrggbbaa"
//   password, url    required
//   bool, corner, time have no rules; a time is "HH:mm"
//   line, area       no rules. They are drawn and dragged on the live view of the editor.
// The script gets a number for "int" and "float", true or false for "bool" and text for the rest.
//
// A "line" is two points and an "area" three to sixteen corners, each point as [x, y] in fractions of
// the picture: [0, 0] is the top left corner, [1, 1] the bottom right. So they fit every stream size.
// The functions of "std/geometry" take them as they are: crossed(settings.gate, from, to),
// inside(settings.zone, point).
//
// Every input may have a `label`, a `help` line shown under the field, a `group` (inputs with the
// same group stand under one heading) and a `default`.
//
// The values are saved on the camera for each script file, apart from the code, so a background
// script uses them too and they survive an update of the script. A script reads them when it starts:
// a change in the panel applies at the next start. Without a saved value the default is used, so a
// script runs the same on a camera where nobody opened the panel.
//
// Write the object inside `inputs( ... )` with plain values only (text, numbers, true, false, lists):
// the editor reads the fields from the source of the script, without running it.
// A value of type "password" is not in the script file, but it is saved on the camera as plain text.

/** @typedef {{ label?: string, help?: string, group?: string }} Common */
/** @typedef {Common & { type: "text", default?: string, required?: boolean, maxLength?: number, pattern?: string }} TextInput A line of text. `pattern` is a regular expression the whole text must match. */
/** @typedef {Common & { type: "int", default?: number, min?: number, max?: number, step?: number, unit?: string }} IntInput A whole number. */
/** @typedef {Common & { type: "float", default?: number, min?: number, max?: number, step?: number, unit?: string }} FloatInput A number. */
/** @typedef {Common & { type: "bool", default?: boolean }} BoolInput A switch. */
/** @typedef {Common & { type: "select", default?: string, options: (string | { value: string, label: string })[] }} SelectInput One of a list. */
/** @typedef {Common & { type: "corner", default?: "top left" | "top right" | "bottom left" | "bottom right" }} CornerInput One of the four corners of the picture. */
/** @typedef {Common & { type: "line", default?: number[][] }} LineInput A line in the picture: two points as [x, y] in fractions of the picture. */
/** @typedef {Common & { type: "area", default?: number[][] }} AreaInput An area in the picture: three to sixteen corners as [x, y] in fractions of the picture. */
/** @typedef {Common & { type: "color", default?: string, alpha?: boolean }} ColorInput A colour as "#rrggbb"; with `alpha` also "#rrggbbaa". */
/** @typedef {Common & { type: "password", default?: string, required?: boolean }} PasswordInput A secret, hidden in the panel. */
/** @typedef {Common & { type: "url", default?: string, required?: boolean }} UrlInput An address that starts with http:// or https://. */
/** @typedef {Common & { type: "time", default?: string }} TimeInput A time of day as "HH:mm". */
/** @typedef {TextInput | IntInput | FloatInput | BoolInput | SelectInput | CornerInput | ColorInput | PasswordInput | UrlInput | TimeInput | LineInput | AreaInput} Input */

/**
 * The value a script gets for an input: a number for "int" and "float", a boolean for "bool", a list of
 * points for "line" and "area", text for the rest.
 * @template T
 * @typedef {T extends { type: "int" | "float" } ? number : T extends { type: "bool" } ? boolean : T extends { type: "line" | "area" } ? [number, number][] : string} ValueOf
 */

const TYPES = ["text", "int", "float", "bool", "select", "corner", "color", "password", "url", "time", "line", "area"];
const MAX_TEXT = 500;
const CORNERS = ["top left", "top right", "bottom left", "bottom right"];

// The host puts the saved values of the script that runs in here when it starts a run.
/** @type {Record<string, unknown> | null} */
const SAVED = /*@saved*/ null;

/**
 * The values a "select" or a "corner" allows.
 * @param {SelectInput | CornerInput} input
 * @returns {string[]}
 */
function values(input) {
  if (input.type === "corner") return CORNERS;
  return input.options.map((o) => (typeof o === "string" ? o : o.value));
}

/**
 * What is wrong with the declaration of the inputs, or null. `inputs` throws a TypeError with this text.
 * @param {unknown} spec The object given to `inputs`.
 * @returns {string | null}
 */
export function problem(spec) {
  if (spec === null || typeof spec !== "object" || Array.isArray(spec)) return "inputs() needs an object with one entry for each input";
  for (const [name, input] of Object.entries(spec)) {
    const at = 'The input "' + name + '"';
    if (input === null || typeof input !== "object") return at + " must be an object such as { type: \"text\" }";
    if (!TYPES.includes(input.type)) return at + " has no known type. The types are " + TYPES.join(", ");
    for (const key of ["label", "help", "group", "unit", "pattern"]) {
      if (input[key] !== undefined && typeof input[key] !== "string") return at + ": " + key + " must be text";
    }
    for (const key of ["min", "max", "step", "maxLength"]) {
      if (input[key] !== undefined && (typeof input[key] !== "number" || !Number.isFinite(input[key]))) return at + ": " + key + " must be a number";
    }
    if (input.min !== undefined && input.max !== undefined && input.min > input.max) return at + ": min is above max";
    if (input.type === "select") {
      const good = Array.isArray(input.options) && input.options.length > 0 && input.options.every((/** @type {unknown} */ o) => typeof o === "string" || (o !== null && typeof o === "object" && typeof (/** @type {any} */ (o).value) === "string" && typeof (/** @type {any} */ (o).label) === "string"));
      if (!good) return at + ' needs options: a list of texts, or of { value: "..", label: ".." }';
    }
    if (input.pattern !== undefined) {
      try {
        new RegExp(input.pattern);
      } catch {
        return at + ": pattern is not a regular expression";
      }
    }
    if (input.default !== undefined) {
      const wrong = check(input, input.default);
      if (wrong) return at + ": the default " + wrong;
    }
  }
  return null;
}

/**
 * The value of an input that nobody has set: its `default`, or the empty value of its type
 * ("" for text, the lowest allowed number or 0, false, the first option, "top left", "#ffffff", "00:00").
 * @param {Input} input
 * A line starts across the middle of the picture, an area as a box around its centre.
 * @returns {string | number | boolean | number[][]}
 */
export function initial(input) {
  if (input.default !== undefined) return input.default;
  switch (input.type) {
    case "int":
    case "float":
      return Math.min(Math.max(0, input.min ?? 0), input.max ?? Infinity);
    case "bool":
      return false;
    case "select":
    case "corner":
      return values(input)[0];
    case "color":
      return "#ffffff";
    case "time":
      return "00:00";
    case "line":
      return [[0.25, 0.5], [0.75, 0.5]];
    case "area":
      return [[0.25, 0.25], [0.75, 0.25], [0.75, 0.75], [0.25, 0.75]];
    default:
      return "";
  }
}

/**
 * Checks a value against the rules of its input. Returns null when it is good, otherwise the rest of
 * a sentence that says what is wrong, for example "must be at least 1".
 * @param {Input} input
 * @param {unknown} value
 * @returns {string | null}
 */
export function check(input, value) {
  switch (input.type) {
    case "int":
    case "float":
      if (typeof value !== "number" || !Number.isFinite(value)) return "must be a number";
      if (input.type === "int" && !Number.isInteger(value)) return "must be a whole number";
      if (input.min !== undefined && value < input.min) return "must be at least " + input.min;
      if (input.max !== undefined && value > input.max) return "must be at most " + input.max;
      return null;
    case "bool":
      return typeof value === "boolean" ? null : "must be true or false";
    case "line":
    case "area": {
      const what = input.type === "line" ? "must be two points such as [[0.2, 0.5], [0.8, 0.5]]" : "must be 3 to 16 points such as [[0.2, 0.2], [0.8, 0.2], [0.5, 0.8]]";
      if (!Array.isArray(value) || (input.type === "line" ? value.length !== 2 : value.length < 3 || value.length > 16)) return what;
      for (const point of value) {
        if (!Array.isArray(point) || point.length !== 2 || !point.every((n) => typeof n === "number" && n >= 0 && n <= 1)) return what + ", with every number from 0 to 1";
      }
      if (input.type === "line" && value[0][0] === value[1][0] && value[0][1] === value[1][1]) return "must have two different points";
      return null;
    }
  }
  if (typeof value !== "string") return "must be text";
  switch (input.type) {
    case "select":
    case "corner":
      return values(input).includes(value) ? null : "must be one of: " + values(input).join(", ");
    case "color":
      if (/^#[0-9a-f]{6}$/i.test(value) || (input.alpha && /^#[0-9a-f]{8}$/i.test(value))) return null;
      return input.alpha ? "must be a colour such as #ffcc33 or #ffcc33cc" : "must be a colour such as #ffcc33";
    case "time":
      return /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? null : "must be a time such as 08:30";
  }
  if (value === "") return input.required ? "must not be empty" : null;
  if (/[\r\n]/.test(value)) return "must be one line";
  const most = input.type === "text" ? (input.maxLength ?? MAX_TEXT) : MAX_TEXT;
  if (value.length > most) return "must be at most " + most + " characters long";
  if (input.type === "url" && !/^https?:\/\/[^\s/]+\S*$/i.test(value)) return "must be an address that starts with http:// or https://";
  if (input.type === "text" && input.pattern !== undefined && !new RegExp("^(?:" + input.pattern + ")$").test(value)) return "does not have the expected form";
  return null;
}

/**
 * Declares the inputs of the script and returns their values: what was saved in the editor's Inputs
 * panel, or the default. A saved value that breaks a rule is replaced by the default, with a warning
 * in the log. Call it once, near the top of the script, with plain values only.
 * A mistake in the declaration itself is a bug in the script and throws a TypeError.
 * @template {Record<string, Input>} T
 * @param {T} spec One entry for each input: the name of the value, and its type and rules.
 * @returns {{ readonly [K in keyof T]: ValueOf<T[K]> }}
 * @example
 * const settings = inputs({ minutes: { type: "int", label: "Refresh", default: 15, min: 1, unit: "min" } });
 * sleep(settings.minutes * 60000);
 */
export function inputs(spec) {
  const wrong = problem(spec);
  if (wrong) throw new TypeError(wrong);
  /** @type {Record<string, unknown>} */
  const result = {};
  for (const [name, input] of Object.entries(spec)) {
    result[name] = initial(input);
    if (SAVED && Object.hasOwn(SAVED, name)) {
      const broken = check(input, SAVED[name]);
      if (broken) log.warn('The input "' + (input.label || name) + '" ' + broken + ". The default is used.");
      else result[name] = SAVED[name];
    }
  }
  return /** @type {any} */ (Object.freeze(result));
}

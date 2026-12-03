// std/draw: the look of the services, drawn with the overlay package. A widget in a corner, and boxes,
// lines and areas over the whole picture.
//
//   import { corner, frame, COLORS } from "std/draw";
//   const [panel, err] = overlay.add(...corner(settings, 340, 96), 340, 96);
//   frame(panel, 340, 96);
//   overlay.text(panel, 24, 20, "Hello", 30, COLORS.text);
//   overlay.show(panel);
//
//   import { canvas, box, path } from "std/draw";
//   const [picture, err] = canvas(settings);            // one overlay over the whole picture
//   overlay.clear(picture.id);
//   path(picture, settings.gate, COLORS.accent, "Gate"); // a "line" or "area" input
//   boxes(picture, frame.tracks);                        // the tracks of "std/scene", each in its box
//   overlay.show(picture.id);
//
//   import { card } from "std/draw";
//   card(panel, 340, 148, { title: "SPEED", value: "42 km/h", note: "12 measured" }); // a whole widget in one call
//
// An overlay is drawn in pixels of the stream and placed by a fraction of the picture, so every
// function that places something needs the size of the stream. Give it as an object with
// `streamWidth` and `streamHeight`, and `position` for a corner: the values of a service's inputs fit
// as they are.
//
// A drawing call can fail (the overlay is gone, 500 shapes are reached): these functions return the
// first error, or null. Lines and boxes are a few shapes each, so 500 shapes are about 100 boxes.

/** @typedef {{ code: number, message: string }} Err */
/** @typedef {{ streamWidth: number, streamHeight: number }} Stream The size of the stream, in pixels. */
/** @typedef {{ id: number, width: number, height: number }} Canvas An overlay over the whole picture. */
/** @typedef {[number, number] | number[] | { x: number, y: number }} Point A place as fractions of the picture. */

import { format } from "std/time";

/** The colours of the services: the dark panel, its outline, the yellow accent, text, quiet text, good and bad. */
export const COLORS = Object.freeze({ back: "#0c0c0ce6", outline: "#3a3a3c", accent: "#ffcc33", text: "#ffffff", quiet: "#a1a1a8", good: "#30d158", bad: "#ff6961", dark: "#000000" });

/**
 * Where a widget goes: the corner chosen in the inputs, 40 pixels from the edges.
 * @param {Stream & { position: string }} settings `position` is "top left", "top right", "bottom left" or "bottom right" (an input of type "corner").
 * @param {number} width Width of the widget in pixels.
 * @param {number} height Height of the widget in pixels.
 * @returns {[number, number]} The place as a fraction of the picture, for overlay.add.
 * @example
 * const [panel, err] = overlay.add(...corner(settings, 340, 96), 340, 96);
 */
export function corner(settings, width, height) {
  const x = settings.position.includes("right") ? settings.streamWidth - width - 40 : 40;
  const y = settings.position.includes("bottom") ? settings.streamHeight - height - 40 : 40;
  return [Math.max(0, x) / settings.streamWidth, Math.max(0, y) / settings.streamHeight];
}

/**
 * The background of a widget: the dark panel with its outline and the accent bar on the left edge.
 * Draw it first, after overlay.clear.
 * @param {number} id The overlay.
 * @param {number} width Width of the widget in pixels.
 * @param {number} height Height of the widget in pixels.
 * @param {string} [accent] Colour of the bar, the yellow accent without it.
 * @returns {Err | null}
 * @example
 * overlay.clear(panel);
 * frame(panel, 340, 96);
 */
export function frame(id, width, height, accent) {
  return overlay.rect(id, 0, 0, width, height, COLORS.back, 0) || overlay.rect(id, 0, 0, width, height, COLORS.outline, 2) || overlay.rect(id, 0, 0, 4, height, accent ?? COLORS.accent, 0);
}

/**
 * A filled circle, made of thin rows (the overlay package draws only text, boxes and lines).
 * @param {number} id The overlay.
 * @param {number} cx Middle, pixels from the left.
 * @param {number} cy Middle, pixels from the top.
 * @param {number} r Radius in pixels.
 * @param {string} color
 * @returns {Err | null}
 * @example
 * disc(panel, 44, 48, 14, COLORS.good);
 */
export function disc(id, cx, cy, r, color) {
  cx = Math.round(cx);
  cy = Math.round(cy);
  r = Math.round(r);
  for (let dy = -r; dy < r; dy += 2) {
    const half = Math.sqrt(Math.max(0, r * r - (dy + 1) * (dy + 1)));
    const err = overlay.rect(id, cx - half, cy + dy, 2 * half, 2, color, 0);
    if (err) return err;
  }
  return null;
}

/**
 * An overlay over the whole picture, for boxes, lines and areas. Returns the canvas and null, or
 * null and the error. A stream larger than 1920 x 1080 gets a canvas of half its size, so draw
 * with `box` and `path`, which work in fractions of the picture.
 * @param {Stream} settings The size of the stream.
 * @returns {[Canvas, null] | [null, Err]}
 * @example
 * const [picture, err] = canvas(settings);
 * if (err) throw new Error(err.message);
 */
export function canvas(settings) {
  let width = Math.round(settings.streamWidth);
  let height = Math.round(settings.streamHeight);
  while (width * height > 1920 * 1080) {
    width = Math.floor(width / 2);
    height = Math.floor(height / 2);
  }
  const [id, err] = overlay.add(0, 0, width, height);
  if (err) return [null, err];
  return [{ id, width, height }, null];
}

/**
 * A small tag: text on a filled box. The width of a text cannot be measured, so the box is as
 * wide as the text is at most.
 * @param {number} id The overlay.
 * @param {number} x Left edge in pixels.
 * @param {number} y Top edge in pixels.
 * @param {string} text
 * @param {string} [color] Colour of the box, the yellow accent without it. The text is black.
 * @param {number} [size] Size of the text, 18 without it.
 * @returns {Err | null}
 * @example
 * tag(panel, 20, 20, "Car 42 km/h");
 */
export function tag(id, x, y, text, color, size) {
  const s = size ?? 18;
  const width = Math.round(text.length * s * 0.62 + s * 0.8);
  return overlay.rect(id, Math.round(x), Math.round(y), width, Math.round(s * 1.5), color ?? COLORS.accent, 0) || overlay.text(id, Math.round(x + s * 0.4), Math.round(y + s * 0.12), text, s, COLORS.dark);
}

/**
 * A box around an object, with a tag above it (inside the box at the top edge of the picture).
 * @param {Canvas} picture The canvas.
 * @param {{ left: number, top: number, right: number, bottom: number }} area The box in fractions of the picture, for example `track.box`.
 * @param {string} [label] The text of the tag. Without it only the box is drawn.
 * @param {string} [color] The yellow accent without it.
 * @returns {Err | null}
 * @example
 * for (const track of frame.tracks) box(picture, track.box, track.kind);
 */
export function box(picture, area, label, color) {
  const x = Math.round(area.left * picture.width);
  const y = Math.round(area.top * picture.height);
  const w = Math.max(4, Math.round((area.right - area.left) * picture.width));
  const h = Math.max(4, Math.round((area.bottom - area.top) * picture.height));
  const err = overlay.rect(picture.id, x, y, w, h, color ?? COLORS.accent, 3);
  if (err || !label) return err;
  return tag(picture.id, x, y >= 27 ? y - 27 : y, label, color);
}

/**
 * A line or the outline of an area, with a tag at its middle.
 * @param {Canvas} picture The canvas.
 * @param {Point[]} points Two points draw a line, more draw a closed outline: the value of a "line" or "area" input.
 * @param {string} [color] The yellow accent without it.
 * @param {string} [label] The text of the tag. Without it only the line is drawn.
 * @returns {Err | null}
 * @example
 * path(picture, settings.gate, COLORS.accent, "Gate");
 */
export function path(picture, points, color, label) {
  const at = points.map((p) => (Array.isArray(p) ? [p[0], p[1]] : [p.x, p.y])).map(([x, y]) => [Math.round(x * picture.width), Math.round(y * picture.height)]);
  const last = at.length > 2 ? at.length : at.length - 1;
  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < at.length; i++) {
    sumX += at[i][0];
    sumY += at[i][1];
    if (i >= last) continue;
    const next = at[(i + 1) % at.length];
    const err = overlay.line(picture.id, at[i][0], at[i][1], next[0], next[1], color ?? COLORS.accent, 3);
    if (err) return err;
  }
  if (!label || at.length === 0) return null;
  return tag(picture.id, sumX / at.length - label.length * 5, sumY / at.length - 13, label, color);
}

/**
 * A box around every track, each with a tag: what `label` returns for it, or its kind.
 * @param {Canvas} picture The canvas.
 * @param {Iterable<{ kind: string, box: { left: number, top: number, right: number, bottom: number }, data: Record<string, any> }>} tracks The tracks of a frame of "std/scene".
 * @param {(track: any) => string} [label] The text for a track. Without it the kind of the object.
 * @param {(track: any) => string | undefined} [color] The colour for a track. Without it, or when it returns nothing, the yellow accent.
 * @returns {Err | null}
 * @example
 * boxes(picture, frame.tracks, (track) => track.data.speed ?? track.kind);
 */
export function boxes(picture, tracks, label, color) {
  for (const track of tracks) {
    const err = box(picture, track.box, label ? label(track) : track.kind || "Object", color ? color(track) : undefined);
    if (err) return err;
  }
  return null;
}

/** @type {Map<number, string>} What each card shows, so that a card is only drawn again when something changed. */
const cards = new Map();

/**
 * A whole widget in one call: the frame, a small title with the time beside it, one large value and
 * a note under it. It clears and shows the overlay itself, and draws only when something changed,
 * so call it as often as you like.
 * @param {number} id The overlay.
 * @param {number} width Width of the widget in pixels, 300 or more.
 * @param {number} height Height of the widget in pixels, 140 or more.
 * @param {{ title: string, value: string, note?: string, accent?: string }} content `title` in capitals, `value` large, `note` small under it. `accent` colours the bar and the value, for example COLORS.bad.
 * @returns {Err | null}
 * @example
 * card(panel, 340, 148, { title: "VISITORS", value: "128", note: "today, 12 in the last hour" });
 */
export function card(id, width, height, content) {
  const clock = format(new Date(), "HH:mm");
  const state = JSON.stringify([width, height, content, clock]);
  if (cards.get(id) === state) return null;
  // A value that is a sentence, not a number, is set smaller so it fits.
  const size = content.value.length > 9 ? 26 : 52;
  const err =
    overlay.clear(id) ||
    frame(id, width, height, content.accent) ||
    overlay.text(id, 24, 14, content.title, 18, COLORS.quiet) ||
    overlay.text(id, width - 74, 14, clock, 18, COLORS.quiet) ||
    overlay.text(id, 24, size === 52 ? 38 : 56, content.value, size, content.accent ?? COLORS.text) ||
    (content.note ? overlay.text(id, 24, height - 40, content.note, 16, COLORS.quiet) : null) ||
    overlay.show(id);
  if (!err) cards.set(id, state);
  return err;
}

// std/geometry: points, lines and areas in the picture. Did something cross a line, is it inside an area.
//
//   import { crossed, inside } from "std/geometry";
//   const hit = crossed(settings.gate, track.previous, track);
//   if (hit) log.info("crossed, direction " + hit.direction);
//   if (inside(settings.zone, track)) log.info("in the zone");
//
// A point is [x, y] or an object with `x` and `y`, so a track of "std/scene" is a point as it is.
// A line is two points, an area a list of corners: the values of the inputs "line" and "area" of
// "std/inputs". All numbers are fractions of the picture: [0, 0] is the top left corner, [1, 1] the
// bottom right, x grows to the right and y grows downwards.
//
// These functions cannot fail, so they return plain values.

/** @typedef {[number, number] | number[] | { x: number, y: number }} Point A place in the picture. */
/** @typedef {{ left: number, top: number, right: number, bottom: number }} Box A box in the picture. */

/**
 * @param {Point} p
 * @returns {[number, number]}
 */
function xy(p) {
  return Array.isArray(p) ? [p[0], p[1]] : [p.x, p.y];
}

/**
 * On which side of a line a point is, seen from the first point of the line towards the second:
 * 1 on the right, -1 on the left, 0 exactly on the line (which runs on beyond its two points).
 * @param {Point[]} line Two points.
 * @param {Point} point
 * @returns {1 | -1 | 0}
 * @example
 * side([[0, 0.5], [1, 0.5]], [0.5, 0.9]); // 1: below a line drawn from left to right
 */
export function side(line, point) {
  const [ax, ay] = xy(line[0]);
  const [bx, by] = xy(line[1]);
  const [px, py] = xy(point);
  const cross = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
  return cross > 0 ? 1 : cross < 0 ? -1 : 0;
}

/**
 * Whether a move from one place to the next went over a line, between its two points.
 * Returns null when it did not. Otherwise `direction` is 1 for a move to the right side of the line
 * (seen from its first point towards its second) and -1 for a move to the left side, and `at` tells
 * where on the way the line was met: 0 at `from`, 1 at `to`. With the times of both places,
 * `fromTime + at * (toTime - fromTime)` is the moment of the crossing.
 * @param {Point[]} line Two points.
 * @param {Point | null | undefined} from Where it was. null gives null, so a first sighting needs no check.
 * @param {Point} to Where it is now.
 * @returns {{ direction: 1 | -1, at: number } | null}
 * @example
 * const hit = crossed(settings.gate, track.previous, track);
 * if (hit && hit.direction === 1) count++;
 */
export function crossed(line, from, to) {
  if (!from) return null;
  const [ax, ay] = xy(line[0]);
  const [bx, by] = xy(line[1]);
  const [px, py] = xy(from);
  const [qx, qy] = xy(to);
  const dx = qx - px;
  const dy = qy - py;
  const lx = bx - ax;
  const ly = by - ay;
  const det = dx * ly - dy * lx;
  if (det === 0) return null;
  // The way is p + t (q - p), the line a + u (b - a): they meet where both t and u are from 0 to 1.
  const t = ((ax - px) * ly - (ay - py) * lx) / det;
  const u = ((ax - px) * dy - (ay - py) * dx) / det;
  if (t <= 0 || t > 1 || u < 0 || u > 1) return null;
  return { direction: lx * dy - ly * dx > 0 ? 1 : -1, at: t };
}

/**
 * Whether a point is inside an area. A point exactly on the edge may count as either.
 * @param {Point[]} area Three or more corners, in order around the area.
 * @param {Point} point
 * @returns {boolean}
 * @example
 * if (inside(settings.zone, track)) log.info(track.id + " is in the zone");
 */
export function inside(area, point) {
  const [px, py] = xy(point);
  let within = false;
  for (let i = 0, j = area.length - 1; i < area.length; j = i++) {
    const [ax, ay] = xy(area[i]);
    const [bx, by] = xy(area[j]);
    if (ay > py !== by > py && px < ((bx - ax) * (py - ay)) / (by - ay) + ax) within = !within;
  }
  return within;
}

/**
 * The distance between two points, in fractions of the picture. A picture is wider than high, so
 * give its `aspect` (width divided by height, 16 / 9 for most streams) to get a distance that is
 * the same in every direction, measured in picture heights.
 * @param {Point} a
 * @param {Point} b
 * @param {number} [aspect] Width of the picture divided by its height. Without it x and y count the same.
 * @returns {number}
 * @example
 * distance([0, 0], [1, 1], 16 / 9); // 2.04 picture heights
 */
export function distance(a, b, aspect) {
  const [ax, ay] = xy(a);
  const [bx, by] = xy(b);
  return Math.hypot((bx - ax) * (aspect ?? 1), by - ay);
}

/**
 * The middle of a box.
 * @param {Box} box
 * @returns {[number, number]}
 * @example
 * const [x, y] = centre(track.box);
 */
export function centre(box) {
  return [(box.left + box.right) / 2, (box.top + box.bottom) / 2];
}

/**
 * The middle of a line or of an area (the average of its points): a place for its label.
 * @param {Point[]} points
 * @returns {[number, number]}
 * @example
 * const [x, y] = middle(settings.gate);
 */
export function middle(points) {
  let x = 0;
  let y = 0;
  for (const p of points) {
    const [px, py] = xy(p);
    x += px;
    y += py;
  }
  return [x / points.length, y / points.length];
}

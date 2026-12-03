// std/geometry: sides, crossings, areas, distances.
// Run with: node scripts/camrun.mjs tests/std-geometry.js
import { test, assert, summary } from "std/test";
import { side, crossed, inside, distance, centre, middle } from "std/geometry";

const gate = [[0.2, 0.5], [0.8, 0.5]]; // drawn from left to right

test("side: right is below a line drawn from left to right", () => {
  assert.equal(side(gate, [0.5, 0.9]), 1);
  assert.equal(side(gate, [0.5, 0.1]), -1);
  assert.equal(side(gate, [0.5, 0.5]), 0);
  assert.equal(side(gate, { x: 0.5, y: 0.9 }), 1, "a point as an object");
  assert.equal(side([[0.8, 0.5], [0.2, 0.5]], [0.5, 0.9]), -1, "the other way round");
});

test("crossed: direction and the place on the way", () => {
  const down = crossed(gate, [0.5, 0.4], [0.5, 0.8]);
  assert.equal(down && down.direction, 1);
  assert.equal(down && Math.round(down.at * 100), 25, "a quarter of the way");
  const up = crossed(gate, { x: 0.5, y: 0.6 }, { x: 0.5, y: 0.4 });
  assert.equal(up && up.direction, -1);
  assert.equal(up && Math.round(up.at * 100), 50);
});

test("crossed: no crossing", () => {
  assert.equal(crossed(gate, null, [0.5, 0.8]), null, "a first sighting");
  assert.equal(crossed(gate, undefined, [0.5, 0.8]), null);
  assert.equal(crossed(gate, [0.5, 0.1], [0.5, 0.4]), null, "stays above");
  assert.equal(crossed(gate, [0.1, 0.4], [0.1, 0.8]), null, "passes beside the line");
  assert.equal(crossed(gate, [0.9, 0.4], [0.9, 0.8]), null);
  assert.equal(crossed(gate, [0.3, 0.4], [0.6, 0.4]), null, "moves along it");
  assert.equal(crossed(gate, [0.5, 0.5], [0.5, 0.8]), null, "starting on the line is not a crossing");
  assert.equal(crossed(gate, [0.5, 0.4], [0.5, 0.4]), null, "standing still");
});

test("crossed: ending on the line counts once", () => {
  const first = crossed(gate, [0.5, 0.4], [0.5, 0.5]);
  assert.equal(first && first.at, 1);
  assert.equal(crossed(gate, [0.5, 0.5], [0.5, 0.6]), null, "and not again with the next step");
});

test("crossed: a slanted line", () => {
  const line = [[0.1, 0.1], [0.9, 0.9]];
  const hit = crossed(line, [0.2, 0.8], [0.8, 0.2]);
  assert.equal(hit && hit.direction, -1);
  assert.equal(hit && Math.round(hit.at * 100), 50);
});

test("inside", () => {
  const zone = [[0.2, 0.2], [0.8, 0.2], [0.8, 0.8], [0.2, 0.8]];
  assert.equal(inside(zone, [0.5, 0.5]), true);
  assert.equal(inside(zone, { x: 0.21, y: 0.79 }), true);
  assert.equal(inside(zone, [0.1, 0.5]), false);
  assert.equal(inside(zone, [0.5, 0.9]), false);
  const corner = [[0.1, 0.1], [0.9, 0.1], [0.9, 0.9], [0.5, 0.9], [0.5, 0.5], [0.1, 0.5]]; // an L
  assert.equal(inside(corner, [0.7, 0.7]), true);
  assert.equal(inside(corner, [0.3, 0.7]), false, "the cut-out of the L");
  assert.equal(inside(corner, [0.3, 0.3]), true);
  assert.equal(inside([[0, 0], [1, 0], [0, 1]], [0.2, 0.2]), true, "a triangle");
  assert.equal(inside([[0, 0], [1, 0], [0, 1]], [0.8, 0.8]), false);
});

test("distance, centre and middle", () => {
  assert.equal(distance([0, 0], [0.3, 0.4]), 0.5);
  assert.equal(Math.round(distance([0, 0], [1, 0], 16 / 9) * 1000), 1778);
  assert.equal(distance({ x: 0.5, y: 0.5 }, [0.5, 0.5]), 0);
  assert.equal(centre({ left: 0.2, top: 0.4, right: 0.4, bottom: 0.8 }).map((n) => Math.round(n * 100)), [30, 60]);
  assert.equal(middle(gate), [0.5, 0.5]);
  assert.equal(middle([[0, 0], [1, 0], [1, 1], [0, 1]]), [0.5, 0.5]);
});

summary();

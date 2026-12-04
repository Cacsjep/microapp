// Test of std/aoa on the camera. It needs AXIS Object Analytics running; a scenario of the type
// "Occupancy in area" and one of the type "Crossline counting" are used when they are there.
// It resets the counts of the counting scenario. Run: node scripts/camrun.mjs tests/std-aoa.js
import { test, assert, summary } from "std/test";
import { scenarios, occupancy, counts, resetCounts } from "std/aoa";

const [list, listErr] = scenarios();
const area = (list || []).find((s) => s.type === "occupancyInArea");
const line = (list || []).find((s) => s.type === "crosslinecounting");

test("scenarios lists id, name, type and classes", () => {
  assert.noError(listErr, "scenarios");
  for (const s of list || []) {
    assert.ok(Number.isInteger(s.id) && s.name.length > 0 && s.type.length > 0 && Array.isArray(s.classes), JSON.stringify(s));
    log.info("scenario: " + JSON.stringify(s));
  }
});

test("occupancy by id and by name", () => {
  if (!area) return log.warn("no Occupancy in area scenario on this camera: not tested");
  const [byId, err] = occupancy(area.id);
  assert.noError(err, "by id");
  assert.ok(byId && typeof byId.total === "number" && typeof byId.human === "number" && byId.car === 0 + byId.car && byId.time.length > 0, JSON.stringify(byId));
  const [byName, nameErr] = occupancy(area.name);
  assert.noError(nameErr, "by name");
  log.info("occupancy: " + JSON.stringify(byName));
});

test("counts and resetCounts", () => {
  if (!line) return log.warn("no Crossline counting scenario on this camera: not tested");
  assert.equal(resetCounts(line.name), null, "reset");
  const [count, err] = counts(line.name);
  assert.noError(err, "counts");
  assert.ok(count && count.total === 0 && count.human === 0 && count.since.length > 0, JSON.stringify(count));
  log.info("counts: " + JSON.stringify(count));
});

test("a scenario of the wrong type, and one that is not there", () => {
  if (line) {
    const [, wrong] = occupancy(line.id);
    assert.ok(wrong && wrong.code === 2004, JSON.stringify(wrong));
  }
  const [, missing] = occupancy("No such scenario");
  assert.ok(missing && missing.code === 9, JSON.stringify(missing));
  let thrown = null;
  try {
    occupancy(/** @type {any} */ ({}));
  } catch (e) {
    thrown = e;
  }
  assert.ok(thrown instanceof TypeError, "a scenario that is no id and no name throws");
});

if (summary().failed) throw new Error("std/aoa test failed");

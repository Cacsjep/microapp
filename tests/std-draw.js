// std/draw: the corner, the widget frame, discs, tags, boxes and paths. Look at the video while it runs.
// Run with: node scripts/camrun.mjs tests/std-draw.js
import { test, assert, summary } from "std/test";
import { corner, frame, disc, canvas, tag, box, path, boxes, card, COLORS } from "std/draw";

const stream = { streamWidth: 1920, streamHeight: 1080 };

test("corner: 40 pixels from the edges of the chosen corner", () => {
  const px = (position) => corner({ ...stream, position }, 400, 200).map((n, i) => Math.round(n * (i ? 1080 : 1920)));
  assert.equal(px("top left"), [40, 40]);
  assert.equal(px("top right"), [1480, 40]);
  assert.equal(px("bottom left"), [40, 840]);
  assert.equal(px("bottom right"), [1480, 840]);
  assert.equal(corner({ streamWidth: 320, streamHeight: 240, position: "bottom right" }, 400, 300), [0, 0], "a widget larger than the stream stays inside");
});

test("a widget: frame, disc and tag", () => {
  const [panel, err] = overlay.add(...corner({ ...stream, position: "top left" }, 340, 120), 340, 120);
  assert.noError(err);
  assert.equal(frame(panel, 340, 120), null);
  assert.equal(disc(panel, 44, 60, 14, COLORS.good), null);
  assert.equal(disc(panel, 84.4, 60.2, 9.7, COLORS.bad), null, "numbers with fractions");
  assert.equal(tag(panel, 120, 44, "A tag"), null);
  assert.equal(tag(panel, 220, 44, "Red", COLORS.bad, 24), null);
  assert.noError(overlay.show(panel));
  assert.isError(frame(9999, 10, 10), "an overlay that does not exist");
  assert.isError(disc(9999, 10, 10, 5, COLORS.text));
});

test("the whole picture: boxes, a line and an area", () => {
  const [picture, err] = canvas(stream);
  assert.noError(err);
  assert.equal([picture.width, picture.height], [1920, 1080]);
  assert.equal(box(picture, { left: 0.3, top: 0.4, right: 0.4, bottom: 0.6 }, "Car 42 km/h"), null);
  assert.equal(box(picture, { left: 0.5, top: 0, right: 0.6, bottom: 0.2 }, "At the top edge", COLORS.bad), null);
  assert.equal(box(picture, { left: 0.7, top: 0.4, right: 0.75, bottom: 0.5 }), null, "without a label");
  assert.equal(path(picture, [[0.2, 0.7], [0.8, 0.7]], COLORS.accent, "Line"), null);
  assert.equal(path(picture, [{ x: 0.1, y: 0.75 }, { x: 0.9, y: 0.75 }, { x: 0.9, y: 0.95 }, { x: 0.1, y: 0.95 }], COLORS.good, "Area"), null);
  assert.noError(overlay.show(picture.id));
  assert.isError(box({ id: 9999, width: 10, height: 10 }, { left: 0, top: 0, right: 1, bottom: 1 }, "x"));
  assert.isError(path({ id: 9999, width: 10, height: 10 }, [[0, 0], [1, 1]]));
  overlay.remove(picture.id);
});

test("boxes and card", () => {
  const [picture, err] = canvas(stream);
  assert.noError(err);
  const tracks = [{ kind: "Car", box: { left: 0.1, top: 0.3, right: 0.2, bottom: 0.4 }, data: { label: "42 km/h" } }, { kind: "", box: { left: 0.3, top: 0.3, right: 0.4, bottom: 0.4 }, data: {} }];
  assert.equal(boxes(picture, tracks), null);
  assert.equal(boxes(picture, tracks, (t) => t.data.label ?? t.kind, (t) => (t.data.label ? COLORS.bad : undefined)), null);
  assert.isError(boxes({ id: 9999, width: 10, height: 10 }, tracks));
  overlay.remove(picture.id);
  const [panel, addErr] = overlay.add(...corner({ ...stream, position: "bottom left" }, 340, 148), 340, 148);
  assert.noError(addErr);
  assert.equal(card(panel, 340, 148, { title: "SPEED", value: "42 km/h", note: "3 measured" }), null);
  assert.equal(card(panel, 340, 148, { title: "SPEED", value: "42 km/h", note: "3 measured" }), null, "the same again draws nothing");
  assert.equal(card(panel, 340, 148, { title: "SPEED", value: "No vehicle yet", accent: COLORS.bad }), null);
  assert.isError(card(9999, 340, 148, { title: "X", value: "1" }));
});

test("canvas: a stream larger than 1920 x 1080 gets a smaller canvas", () => {
  const [picture, err] = canvas({ streamWidth: 3840, streamHeight: 2160 });
  assert.noError(err);
  assert.equal([picture.width, picture.height], [1920, 1080]);
});

sleep(3000);
summary();

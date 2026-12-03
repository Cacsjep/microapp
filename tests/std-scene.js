// std/scene: the register of tracks, fed with made-up descriptions through a topic of our own.
// Run with: node scripts/camrun.mjs tests/std-scene.js
import { test, assert, summary } from "std/test";
import { watch, describe, crossing, speed, isVehicle } from "std/scene";
import { crossed } from "std/geometry";

const TOPIC = "acap.microservices.topic8";
const [writer, writerErr] = datahub.writer(TOPIC);
const car = (id, y, more) => ({ id, kind: "Car", left: 0.4, top: y - 0.1, right: 0.5, bottom: y, ...more });

/** Publishes a description and returns the frame the scene makes of it. */
function send(scene, text) {
  datahub.publish(writer, text);
  for (let i = 0; i < 20; i++) {
    const [frame, err] = scene.next(200);
    assert.noError(err);
    if (frame) return frame;
  }
  throw new Error("the frame did not arrive");
}

test("watch: a track with its place, its previous place and notes", () => {
  assert.noError(writerErr, "writer");
  const [scene, err] = watch({ topic: TOPIC });
  assert.noError(err);
  const first = send(scene, describe(1000000, [car(7, 0.4)]));
  assert.equal(first.time, 1000000);
  assert.equal(first.tracks.length, 1);
  const track = first.tracks[0];
  assert.equal([track.id, track.kind, track.previous, track.since], ["7", "Car", null, 1000000]);
  assert.equal([Math.round(track.x * 100), Math.round(track.y * 100)], [45, 40], "the middle of the lower edge");
  assert.equal(track.box, { left: 0.4, top: 0.30000000000000004, right: 0.5, bottom: 0.4 });
  track.data.note = "mine";

  const second = send(scene, describe(1000100, [car(7, 0.6)]));
  assert.equal(second.tracks[0] === track, true, "the same object, with the notes");
  assert.equal(track.data.note, "mine");
  assert.equal(track.previous, { x: track.x, y: 0.4, time: 1000000 });
  assert.equal([track.time, track.since], [1000100, 1000000]);
  const hit = crossed([[0.2, 0.5], [0.8, 0.5]], track.previous, track);
  assert.equal(hit && hit.direction, 1);
  assert.equal(hit && Math.round(track.previous.time + hit.at * (track.time - track.previous.time)), 1000050, "the moment of the crossing");
  assert.equal(scene.tracks.size, 1);
  scene.close();
});

test("watch: the same picture twice is not a move, gone and forgotten tracks", () => {
  const [scene, err] = watch({ topic: TOPIC });
  assert.noError(err);
  send(scene, describe(2000000, [car(1, 0.4), car(2, 0.4, { kind: "Human" })]));
  const again = send(scene, describe(2000000, [car(1, 0.4)]));
  assert.equal(again.tracks[0].previous, null, "no previous place from the same moment");
  const left = send(scene, describe(2000100, [car(1, 0.5)], [2]));
  assert.equal(left.gone.map((t) => t.id), ["2"]);
  assert.equal([...scene.tracks.keys()], ["1"]);
  const later = send(scene, describe(2006000, [car(3, 0.5)]));
  assert.equal(later.gone.map((t) => t.id), ["1"], "not seen for more than 5 seconds");
  assert.equal([...scene.tracks.keys()], ["3"]);
  scene.close();
});

test("watch: the centre as the place, at most 64 tracks, other shapes of a description", () => {
  const [scene, err] = watch({ topic: TOPIC, anchor: "centre" });
  assert.noError(err);
  const centred = send(scene, describe(3000000, [car(1, 0.4)]));
  assert.equal(Math.round(centred.tracks[0].y * 100), 35);
  const many = [];
  for (let i = 0; i < 70; i++) many.push(car("m" + i, 0.5));
  const crowd = send(scene, describe(3000100, many));
  assert.equal(crowd.tracks.length, 70);
  assert.equal(scene.tracks.size, 64, "the register is cut");
  assert.equal(scene.tracks.has("1"), false, "the one seen longest ago went first");
  // Boxes from -1 to 1 with y upwards, a width and a height, and text that is no description at all.
  const old = send(scene, JSON.stringify({ frame: { timestamp: "2026-01-01T00:00:00Z", observations: [{ track_id: "o", bounding_box: { left: -0.5, right: 0.5, top: 0.5, bottom: -0.5 }, class: { type: "Truck", score: 0.7 } }, { id: 9, box: { x: 0.1, y: 0.2, width: 0.2, height: 0.3 }, type: "Bus" }, { track_id: "nobox" }] } }));
  assert.equal(old.tracks.map((t) => [t.id, t.kind]), [["o", "Truck"], ["9", "Bus"]]);
  assert.equal(old.tracks[0].box, { left: 0.25, top: 0.25, right: 0.75, bottom: 0.75 });
  assert.equal(old.tracks[1].box, { left: 0.1, top: 0.2, right: 0.30000000000000004, bottom: 0.5 });
  datahub.publish(writer, "this is not JSON");
  assert.equal(scene.next(500), [null, null], "no frame, no error");
  scene.close();
});

test("crossing, speed and isVehicle", () => {
  const [scene, err] = watch({ topic: TOPIC });
  assert.noError(err);
  const first = [[0.2, 0.45], [0.8, 0.45]];
  const second = [[0.2, 0.75], [0.8, 0.75]];
  // 0.1 of the picture every 100 ms: the lines are 0.3 apart, so 300 ms for 10 m, which is 120 km/h.
  const got = [];
  let hits = 0;
  for (let i = 0; i <= 6; i++) {
    const frame = send(scene, describe(4000000 + i * 100, [car("s", 0.3 + i * 0.1), car("p", 0.3 + i * 0.1, { kind: "Human" })]));
    const track = frame.tracks[0];
    const hit = crossing(track, first);
    if (hit) {
      hits++;
      assert.equal([hit.direction, Math.round(hit.time)], [1, 4000150]);
    }
    const kmh = speed(track, first, second, 10);
    if (kmh) got.push(Math.round(kmh));
    assert.equal([isVehicle(track), isVehicle(frame.tracks[1])], [true, false]);
  }
  assert.equal(hits, 1);
  assert.equal(got, [120], "the speed is given once");
  scene.close();
});

test("watch: the camera's own description can be read", () => {
  const [scene, err] = watch();
  assert.noError(err);
  let frames = 0;
  for (let i = 0; i < 10 && frames === 0; i++) {
    const [frame, nextErr] = scene.next(500);
    assert.noError(nextErr);
    if (frame) {
      frames++;
      assert.equal(Number.isFinite(frame.time) && frame.time > 1500000000000, true, "a real time");
      assert.equal(Array.isArray(frame.tracks), true);
      log.info("the camera sees " + frame.tracks.length + " objects" + frame.tracks.map((t) => " " + t.kind + " " + t.id).join(","));
    }
  }
  assert.equal(frames, 1, "the camera described a picture within 5 seconds");
  scene.close();
});

summary();

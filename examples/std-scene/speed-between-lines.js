// Speed between two lines: times every vehicle from one line to the other and shows its speed. Runs until you press Stop.
// Draw the two lines across the road in the live view, measure their distance on the road and enter it. An event fires above the limit.
// Nothing leaves the camera. The speed is an estimate for statistics, as exact as the distance you measured.
import { inputs } from "std/inputs";
import { watch, speed, isVehicle } from "std/scene";
import { canvas, path, boxes, corner, card, COLORS } from "std/draw";

// The inputs: change them in the Inputs panel of the editor, not here.
const settings = inputs({
  first: { type: "line", label: "First line", default: [[0.25, 0.45], [0.75, 0.45]] },
  second: { type: "line", label: "Second line", default: [[0.25, 0.75], [0.75, 0.75]] },
  distance: { type: "float", label: "Distance between the lines", default: 10, min: 0.5, max: 1000, unit: "m", help: "Measured on the road. The longer, the more exact the speed." },
  onlyVehicles: { type: "bool", label: "Only vehicles", default: true, help: "Off: everything that moves is measured, people too." },
  limit: { type: "int", label: "Speed limit", default: 50, min: 1, max: 300, unit: "km/h", help: "Above it the event fires and the speed turns red." },
  eventName: { type: "text", label: "Name of the event", default: "Speeding", required: true, maxLength: 40, pattern: "[A-Za-z][A-Za-z0-9]*", help: "A pulse in the camera's rules, with the speed as its value." },
  position: { type: "corner", label: "Position of the widget", default: "top right", group: "Video" },
  streamWidth: { type: "int", label: "Stream width", default: 1920, min: 320, max: 7680, unit: "px", group: "Video", help: "The stream you watch: everything is drawn in its pixels." },
  streamHeight: { type: "int", label: "Stream height", default: 1080, min: 240, max: 4320, unit: "px", group: "Video" },
});

const [scene, sceneErr] = watch();
if (sceneErr) throw new Error("The camera gives no scene description: " + sceneErr.message);
const [speeding, eventErr] = event.declare({ "tnsaxis:topic0": "CameraApplicationPlatform", "tnsaxis:topic1": settings.eventName, speed: 0, kind: "" }, true);
if (eventErr) throw new Error(eventErr.message);
const [picture, pictureErr] = canvas(settings);
if (pictureErr) throw new Error(pictureErr.message);
const [panel, panelErr] = overlay.add(...corner(settings, 340, 148), 340, 148);
if (panelErr) throw new Error(panelErr.message);

let count = 0;
let sum = 0;
let last = 0;
while (true) {
  const [frame] = scene.next();
  const tracks = frame ? frame.tracks.filter((track) => !settings.onlyVehicles || isVehicle(track)) : [];
  for (const track of tracks) {
    // null until the track has crossed both lines, then its speed, once.
    const kmh = speed(track, settings.first, settings.second, settings.distance);
    if (!kmh) continue;
    count++;
    sum += kmh;
    last = kmh;
    track.data.label = Math.round(kmh) + " km/h";
    track.data.fast = kmh > settings.limit;
    log.info(track.kind + " " + track.id + ": " + kmh.toFixed(1) + " km/h" + (track.data.fast ? ", above the limit" : ""));
    if (track.data.fast) event.send(speeding, { speed: Math.round(kmh), kind: track.kind });
  }
  // The video: both lines, a box around every track with its speed, and the widget.
  overlay.clear(picture.id);
  path(picture, settings.first, COLORS.accent, "1");
  path(picture, settings.second, COLORS.accent, "2");
  boxes(picture, tracks, (track) => track.data.label ?? track.kind, (track) => (track.data.fast ? COLORS.bad : undefined));
  overlay.show(picture.id);
  const note = count ? count + " measured · average " + Math.round(sum / count) + " km/h" : "Waiting for the first one";
  card(panel, 340, 148, { title: "SPEED", value: count ? Math.round(last) + " km/h" : "No vehicle yet", note, accent: last > settings.limit ? COLORS.bad : undefined });
}

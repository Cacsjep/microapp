// What the camera sees: logs every object once when it appears, and draws a box around each. Runs until you press Stop.
// The camera's analytics tell which objects are in the picture; the library "std/scene" follows them as tracks.
import { watch } from "std/scene";
import { canvas, box } from "std/draw";

const [scene, err] = watch();
if (err) throw new Error("The camera gives no scene description: " + err.message);
// The boxes are drawn in pixels of the stream you watch.
const [picture, canvasErr] = canvas({ streamWidth: 1920, streamHeight: 1080 });
if (canvasErr) throw new Error(canvasErr.message);

log.info("Waiting for something to move in front of the camera...");
while (true) {
  // A short wait, so Stop works at once. Without a new picture there is nothing to do.
  const [frame] = scene.next(500);
  if (!frame) continue;
  overlay.clear(picture.id);
  for (const track of frame.tracks) {
    // `previous` is null the first time an object is seen. `data` is ours to keep notes in.
    if (!track.previous) log.info("New: " + (track.kind || "object") + " " + track.id + " at " + track.x.toFixed(2) + ", " + track.y.toFixed(2));
    box(picture, track.box, (track.kind || "Object") + " " + track.id);
  }
  for (const track of frame.gone) log.info("Gone: " + (track.kind || "object") + " " + track.id + " after " + Math.round((track.time - track.since) / 1000) + " s");
  overlay.show(picture.id);
}

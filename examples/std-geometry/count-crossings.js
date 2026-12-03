// Counts what crosses a line, by direction, and what is inside an area. Runs until you press Stop.
// Open the Inputs panel and the live view: the line and the area are drawn there and can be dragged.
import { inputs } from "std/inputs";
import { watch } from "std/scene";
import { crossed, inside } from "std/geometry";

const settings = inputs({
  gate: { type: "line", label: "Counting line", default: [[0.2, 0.6], [0.8, 0.6]] },
  zone: { type: "area", label: "Zone", default: [[0.3, 0.2], [0.7, 0.2], [0.7, 0.5], [0.3, 0.5]] },
});

const [scene, err] = watch();
if (err) throw new Error("The camera gives no scene description: " + err.message);

let forth = 0;
let back = 0;
let inZone = -1;
while (true) {
  const [frame] = scene.next(500);
  if (!frame) continue;
  for (const track of frame.tracks) {
    // A track is a point, and `previous` is where it was one picture earlier: that is all `crossed` needs.
    const hit = crossed(settings.gate, track.previous, track);
    if (!hit) continue;
    if (hit.direction === 1) forth++;
    else back++;
    log.info((track.kind || "Object") + " crossed, " + forth + " in the direction of the arrow, " + back + " against it");
  }
  const now = frame.tracks.filter((track) => inside(settings.zone, track)).length;
  if (now !== inZone) {
    inZone = now;
    log.info(now + " in the zone");
  }
}

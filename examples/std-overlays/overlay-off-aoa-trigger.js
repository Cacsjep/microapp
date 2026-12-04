// Overlay OFF - AOA Trigger: each time a scenario of AXIS Object Analytics fires, hides the camera's privacy
// masks for a while, then shows them again. Runs until you press Stop; stopped while the masks are hidden, they stay hidden.
// Nothing leaves the camera.
import { inputs } from "std/inputs";
import { events } from "std/vapix";
import { enableMasks } from "std/overlays";

// The inputs: change them in the Inputs panel of the editor, not here.
const settings = inputs({
  scenario: { type: "text", label: "Scenario", default: "Scenario 1", required: true, help: "The name of the scenario in AXIS Object Analytics." },
  holdSeconds: { type: "int", label: "Hide masks for", default: 30, min: 1, max: 3600, unit: "s" },
});

// The scenario's event is looked up, because each kind of scenario sends other keys: a counting
// line its totals, an area or a line an "active" that is true while something is there.
const [found, listErr] = events("ObjectAnalytics");
if (listErr) throw new Error(listErr.message);
const wanted = found.find((e) => e.name.endsWith(": " + settings.scenario));
if (!wanted) throw new Error('No event for "' + settings.scenario + '". The camera has: ' + (found.map((e) => e.name.replace(/^.*?: /, "")).join(", ") || "none"));
const [sub, subErr] = event.subscribe(wanted.filter);
if (subErr) throw new Error(subErr.message);
log.info("Masks on: " + (enableMasks(true)?.message ?? "ok"));

while (true) {
  const [ev] = event.wait(sub, 1000);
  // A state also reports when it ends, and once at the start: only its beginning counts.
  if (!ev || ev.values.active === false) continue;
  log.info("Event, masks off: " + (enableMasks(false)?.message ?? "ok"));
  sleep(settings.holdSeconds * 1000);
  while (event.wait(sub, 0)[0]); // drop the events that came while hidden
  log.info("Masks on: " + (enableMasks(true)?.message ?? "ok"));
}

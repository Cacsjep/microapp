// Shows how many people AXIS Object Analytics sees in an area as a text in the video. The text is an
// overlay of the camera itself, so it is in every stream and recording.
// The overlay stays when the script ends: remove it in the camera's pages (Video, Overlays).
import { inputs } from "std/inputs";
import { occupancy } from "std/aoa";
import { list, addText, setDynamicText } from "std/overlays";

const settings = inputs({
  scenario: { type: "text", label: "Scenario", default: "Scenario 2", required: true, help: "The name of an Occupancy in area scenario in AXIS Object Analytics." },
  label: { type: "text", label: "Label", default: "People inside", required: true },
  position: { type: "select", label: "Position", default: "topLeft", options: ["topLeft", "top", "topRight", "bottomLeft", "bottom", "bottomRight"] },
  slot: { type: "int", label: "Dynamic text", default: 1, min: 1, max: 16, help: "Which of the camera's 16 dynamic texts holds the number." },
  every: { type: "float", label: "Check every", default: 2, min: 1, max: 60, unit: "s" },
});

// The overlay holds the code #D<slot>, which the camera replaces with the dynamic text. It is
// added once: a later start finds it in the list.
const text = settings.label + ": #D" + settings.slot;
const [all, listErr] = list();
if (listErr) throw new Error(listErr.message);
if (!all.texts.some((t) => t.text === text)) {
  const [, err] = addText({ text, position: /** @type {any} */ (settings.position), textColor: "white", textBGColor: "semiTransparent" });
  if (err) throw new Error(err.message);
}

let shown = -1;
while (true) {
  const [now, err] = occupancy(settings.scenario);
  if (err) log.warn("No reading: " + err.message);
  else if (now.human !== shown) {
    const failed = setDynamicText(settings.slot, String(now.human));
    if (failed) log.warn("Not shown: " + failed.message);
    else shown = now.human;
  }
  sleep(settings.every * 1000);
}

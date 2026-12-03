// Inputs: values of a script that are changed in fields instead of in the code, with the library "std/inputs".
// Open the Inputs panel (the button above the code), change a value and press Run again.
import { inputs } from "std/inputs";

// One entry for each input: its type, a label, a default and its rules. Write plain values only,
// because the editor reads this object from the text of the script to build the fields.
const settings = inputs({
  greeting: { type: "text", label: "Greeting", default: "Hello", required: true, maxLength: 40 },
  times: { type: "int", label: "How often", default: 3, min: 1, max: 10, help: "The greeting is logged this many times." },
  pause: { type: "float", label: "Pause", default: 0.5, min: 0, max: 5, unit: "s" },
  loud: { type: "bool", label: "In capitals", default: false },
  level: { type: "select", label: "Log as", default: "info", options: ["info", "warn"], group: "More" },
  corner: { type: "corner", label: "A corner", default: "top right", group: "More" },
  accent: { type: "color", label: "A colour", default: "#ffcc33", group: "More" },
  wake: { type: "time", label: "A time of day", default: "08:00", group: "More" },
  site: { type: "url", label: "An address", default: "https://www.axis.com", group: "More" },
  secret: { type: "password", label: "A secret", group: "More", help: "Kept on the camera, not in the script file." },
});

// The values are plain: numbers for "int" and "float", true or false for "bool", text for the rest.
const text = settings.loud ? settings.greeting.toUpperCase() : settings.greeting;
for (let i = 1; i <= settings.times; i++) {
  const line = text + " (" + i + " of " + settings.times + ")";
  if (settings.level === "warn") log.warn(line);
  else log.info(line);
  sleep(settings.pause * 1000);
}
log.info("corner " + settings.corner + ", colour " + settings.accent + ", time " + settings.wake + ", address " + settings.site + ", secret " + (settings.secret ? "set" : "not set"));

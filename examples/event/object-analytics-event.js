// React to an event of AXIS Object Analytics the moment it happens, here each count of a counting line.
// The event is looked up first: an event that just happens has its own keys and no "active".
import { inputs } from "std/inputs";
import { events } from "std/vapix";

const settings = inputs({
  scenario: { type: "text", label: "Scenario", default: "Scenario 1", required: true, help: "The name of the scenario in AXIS Object Analytics." },
});

const [found, err] = events("ObjectAnalytics");
if (err) throw new Error(err.message);
const wanted = found.find((e) => e.name.endsWith(": " + settings.scenario));
if (!wanted) throw new Error('No event for "' + settings.scenario + '". The camera has: ' + found.map((e) => e.name).join(", "));
log.info("Its keys: " + wanted.keys.map((k) => k.name + " (" + k.type + ")").join(", "));

// The filter of the list has the topic and every key with null, so every value arrives.
const [sub, failed] = event.subscribe(wanted.filter);
if (failed) throw new Error(failed.message);
while (true) {
  const [ev, waitErr] = event.wait(sub, 10000);
  if (waitErr) {
    log.error(waitErr.message);
    break;
  }
  if (ev) log.info(wanted.name + ": " + JSON.stringify(ev.values));
}

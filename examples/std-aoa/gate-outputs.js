// Gate for one person: reads how many people AXIS Object Analytics sees in an area and switches two
// outputs of an Axis I/O module. One person: 1 0. Two or more: 1 1. Nobody: 0 0.
// It calls the I/O module in your network, with the user name and the password you give it.
import { inputs } from "std/inputs";
import { occupancy } from "std/aoa";
import { device } from "std/vapix";

const settings = inputs({
  scenario: { type: "text", label: "Scenario", default: "Gate", required: true, help: "The name of an Occupancy in area scenario in AXIS Object Analytics." },
  every: { type: "float", label: "Check every", default: 1, min: 0.5, max: 60, unit: "s" },
  host: { type: "text", label: "Address", default: "10.0.0.20", required: true, group: "I/O module", help: "The address of the module, with a port if it is not the usual one." },
  user: { type: "text", label: "User", default: "root", required: true, group: "I/O module" },
  password: { type: "password", label: "Password", required: true, group: "I/O module" },
  https: { type: "bool", label: "Use https", default: false, group: "I/O module" },
  first: { type: "int", label: "Output for one person", default: 0, min: 0, max: 63, group: "I/O module", help: "The port's id: 0 is the port labelled 1." },
  second: { type: "int", label: "Output for two or more", default: 1, min: 0, max: 63, group: "I/O module" },
});

const io = device({ host: settings.host, user: settings.user, password: settings.password, https: settings.https, insecure: true });
/** @type {[boolean | null, boolean | null]} What the two outputs were last switched to. null: not yet. */
const is = [null, null];

/**
 * Switches an output when it is not in that state already. A failed switch is tried again next round.
 * @param {0 | 1} which
 * @param {boolean} on
 */
function set(which, on) {
  if (is[which] === on) return;
  const err = io.setPort(which === 0 ? settings.first : settings.second, on);
  if (err) return log.warn("Output " + (which + 1) + " not switched: " + err.message);
  is[which] = on;
}

while (true) {
  const [now, err] = occupancy(settings.scenario);
  if (err) log.warn("No reading: " + err.message);
  else {
    if ((now.human >= 1) !== is[0] || (now.human >= 2) !== is[1]) log.info(now.human + " at the gate");
    set(0, now.human >= 1);
    set(1, now.human >= 2);
  }
  sleep(settings.every * 1000);
}

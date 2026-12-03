// Heartbeat: calls an address at a steady pace and keeps the state "Heartbeat" in the camera's event system. Runs until you press Stop.
// Use the state in a rule, for example to record to the SD card while the network is away. Point the address at a monitoring service and it also learns that the camera is alive.
// The request leaves the camera and goes to that address. Nothing else is sent.
import { format } from "std/time";
import { inputs } from "std/inputs";

// The inputs: change them in the Inputs panel of the editor, not here.
const settings = inputs({
  url: { type: "url", label: "Address", default: "https://www.google.at", required: true, help: "The address that is called. Any answer counts as reachable." },
  intervalSeconds: { type: "int", label: "Call every", default: 60, min: 10, max: 3600, unit: "s" },
  failsBeforeOffline: { type: "int", label: "Failures before offline", default: 3, min: 1, max: 20, help: "So many calls in a row must fail before the state turns to offline." },
  eventName: { type: "text", label: "Name of the state", default: "Heartbeat", required: true, maxLength: 40, pattern: "[A-Za-z][A-Za-z0-9]*", help: "The state in the camera's rules. It is active while the address answers." },
  widget: { type: "bool", label: "Show the widget", default: false, group: "Widget", help: "A small status widget in the video." },
  position: { type: "corner", label: "Position", default: "top left", group: "Widget" },
  streamWidth: { type: "int", label: "Stream width", default: 1920, min: 320, max: 7680, unit: "px", group: "Widget", help: "The stream you watch: the widget is drawn in its pixels." },
  streamHeight: { type: "int", label: "Stream height", default: 1080, min: 240, max: 4320, unit: "px", group: "Widget" },
});

const W = 340;
const H = 96;
const TEXT = "#ffffff";
const SEC = "#a1a1a8";
const SEP = "#3a3a3c";
const ACCENT = "#ffcc33";
const HOST = settings.url.replace(/^[a-z]+:\/\//, "").replace(/^www\./, "").split("/")[0];

/**
 * Where the widget goes: the corner chosen in the inputs, 40 pixels from the edges.
 * @returns {[number, number]} The place as a fraction of the picture, for overlay.add.
 */
function corner(width, height) {
  const x = settings.position.includes("right") ? settings.streamWidth - width - 40 : 40;
  const y = settings.position.includes("bottom") ? settings.streamHeight - height - 40 : 40;
  return [x / settings.streamWidth, y / settings.streamHeight];
}

// A filled circle, made of thin rows.
function disc(cx, cy, r, color) {
  for (let dy = -r; dy < r; dy += 2) {
    const half = Math.sqrt(Math.max(0, r * r - (dy + 1) * (dy + 1)));
    overlay.rect(panel, cx - half, cy + dy, 2 * half, 2, color, 0);
  }
}

// A state, not a pulse: it stays as it is until the next change, so a rule can use it as a condition.
const topic = { "tnsaxis:topic0": "CameraApplicationPlatform", "tnsaxis:topic1": settings.eventName };
const [declared, declareErr] = event.declare({ ...topic, active: true }, false);
if (declareErr) throw new Error(declareErr.message);

let panel = 0;
if (settings.widget) {
  const [added, addErr] = overlay.add(...corner(W, H), W, H);
  if (addErr) throw new Error(addErr.message);
  panel = added;
}

function draw(online, detail) {
  overlay.clear(panel);
  overlay.rect(panel, 0, 0, W, H, "#0c0c0ce6", 0);
  overlay.rect(panel, 0, 0, W, H, SEP, 2);
  overlay.rect(panel, 0, 0, 4, H, ACCENT, 0);
  disc(44, 48, 14, online ? "#30d158" : "#ff6961");
  overlay.text(panel, 74, 16, online ? "Online" : "Offline", 30, TEXT);
  overlay.text(panel, 74, 58, HOST + " · " + detail, 16, SEC);
  overlay.text(panel, W - 74, 22, format(new Date(), "HH:mm"), 18, SEC);
  overlay.show(panel);
}

let fails = 0;
let online = null;
while (true) {
  const started = Date.now();
  const [res, err] = http.request({ url: settings.url, method: "GET", timeoutMs: 10000 });
  const took = Date.now() - started;
  fails = err ? fails + 1 : 0;
  // Offline only after several failures in a row, online again with the first answer.
  const now = err ? (fails >= settings.failsBeforeOffline ? false : online ?? true) : true;
  if (now !== online) {
    const failed = event.send(declared, { active: now });
    if (failed) log.error("The event was not sent: " + failed.message);
    else {
      if (now) log.info(HOST + " answers (" + res?.status + ", " + took + " ms): online");
      else log.warn(HOST + " did not answer " + fails + " times in a row: offline. " + err?.message);
      online = now;
    }
  } else if (err) log.warn("No answer from " + HOST + " (" + fails + "): " + err.message);
  if (settings.widget) draw(now, err ? "no answer" : took + " ms");
  sleep(settings.intervalSeconds * 1000);
}

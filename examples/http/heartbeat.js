// Heartbeat: calls an address at a steady pace and keeps the state "Heartbeat" in the camera's event system. Runs until you press Stop.
// Use the state in a rule, for example to record to the SD card while the network is away. Point URL at a monitoring service and it also learns that the camera is alive.
// The request leaves the camera and goes to the host in URL. Nothing else is sent.
import { format } from "std/time";

// ---- Settings ----
const URL = "https://www.google.at"; // the address that is called. Any answer counts as reachable
const INTERVAL_SECONDS = 60; // the time between two calls
const FAILS_BEFORE_OFFLINE = 3; // so many calls in a row must fail before the state turns to offline
const EVENT_NAME = "Heartbeat"; // the name of the state in the camera's rules. It is active while the address answers
const WIDGET = false; // true: a small status widget in the video
const POSITION = "top left"; // "top left", "top right", "bottom left" or "bottom right"
const STREAM = { width: 1920, height: 1080 }; // the stream you watch: the widget is drawn in its pixels
// ---- End of settings ----

const W = 340;
const H = 96;
const TEXT = "#ffffff";
const SEC = "#a1a1a8";
const SEP = "#3a3a3c";
const ACCENT = "#ffcc33";
const HOST = URL.replace(/^[a-z]+:\/\//, "").replace(/^www\./, "").split("/")[0];

// Where the widget goes: the corner named in POSITION, 40 pixels from the edges.
function corner(width, height) {
  const x = POSITION.includes("right") ? STREAM.width - width - 40 : 40;
  const y = POSITION.includes("bottom") ? STREAM.height - height - 40 : 40;
  return [x / STREAM.width, y / STREAM.height];
}

// A filled circle, made of thin rows.
function disc(cx, cy, r, color) {
  for (let dy = -r; dy < r; dy += 2) {
    const half = Math.sqrt(Math.max(0, r * r - (dy + 1) * (dy + 1)));
    overlay.rect(panel, cx - half, cy + dy, 2 * half, 2, color, 0);
  }
}

// A state, not a pulse: it stays as it is until the next change, so a rule can use it as a condition.
const topic = { "tnsaxis:topic0": "CameraApplicationPlatform", "tnsaxis:topic1": EVENT_NAME };
const [declared, declareErr] = event.declare({ ...topic, active: true }, false);
if (declareErr) throw new Error(declareErr.message);

let panel = 0;
if (WIDGET) {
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
  const [res, err] = http.request({ url: URL, method: "GET", timeoutMs: 10000 });
  const took = Date.now() - started;
  fails = err ? fails + 1 : 0;
  // Offline only after several failures in a row, online again with the first answer.
  const now = err ? (fails >= FAILS_BEFORE_OFFLINE ? false : online ?? true) : true;
  if (now !== online) {
    const failed = event.send(declared, { active: now });
    if (failed) log.error("The event was not sent: " + failed.message);
    else {
      if (now) log.info(HOST + " answers (" + res.status + ", " + took + " ms): online");
      else log.warn(HOST + " did not answer " + fails + " times in a row: offline. " + err.message);
      online = now;
    }
  } else if (err) log.warn("No answer from " + HOST + " (" + fails + "): " + err.message);
  if (WIDGET) draw(now, err ? "no answer" : took + " ms");
  sleep(INTERVAL_SECONDS * 1000);
}

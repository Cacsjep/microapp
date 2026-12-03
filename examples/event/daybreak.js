// Daybreak: a "day" state for the camera's event system, worked out from the sun at your place. Runs until you press Stop.
// The state "Daybreak" is active from sunrise to sunset: use it in a rule, for example to switch the IR light. A widget in the video shows the state.
// After an idea of Fred Juhlin's Daybreak app. Nothing leaves the camera: the sun's position is calculated in the script.
import { format, local } from "std/time";
import { inputs } from "std/inputs";

// The inputs: change them in the Inputs panel of the editor, not here.
const settings = inputs({
  place: { type: "text", label: "Place", default: "Vienna", required: true, maxLength: 24, help: "The name shown in the widget." },
  latitude: { type: "float", label: "Latitude", default: 48.21, min: -90, max: 90 },
  longitude: { type: "float", label: "Longitude", default: 16.37, min: -180, max: 180 },
  dayIs: { type: "select", label: "The day lasts from", default: "sunrise to sunset", options: ["sunrise to sunset", "dawn to dusk"], help: "Dawn to dusk: the day starts and ends in twilight, with the sun 6 degrees below the horizon." },
  offsetStart: { type: "int", label: "Move the start of the day", default: 0, min: -180, max: 180, unit: "min", help: "20 starts the day 20 minutes later." },
  offsetEnd: { type: "int", label: "Move the end of the day", default: 0, min: -180, max: 180, unit: "min", help: "-20 ends the day 20 minutes earlier." },
  eventName: { type: "text", label: "Name of the state", default: "Daybreak", required: true, maxLength: 40, pattern: "[A-Za-z][A-Za-z0-9]*", help: "The state in the camera's rules. It is active while it is day." },
  widget: { type: "bool", label: "Show the widget", default: true, group: "Widget", help: "Off: only the state, nothing is drawn into the video." },
  position: { type: "corner", label: "Position", default: "top left", group: "Widget" },
  streamWidth: { type: "int", label: "Stream width", default: 1920, min: 320, max: 7680, unit: "px", group: "Widget", help: "The stream you watch: the widget is drawn in its pixels." },
  streamHeight: { type: "int", label: "Stream height", default: 1080, min: 240, max: 4320, unit: "px", group: "Widget" },
});

const W = 440;
const H = 232;
const TEXT = "#ffffff";
const SEC = "#a1a1a8";
const SEP = "#3a3a3c";
const ACCENT = "#ffcc33";
const RAD = Math.PI / 180;

// Start and end of the day whose noon is nearest to `date`, in milliseconds since 1970.
// `always` is set instead where the sun does not cross the line that day (polar day or night).
function sunTimes(date) {
  const days = Math.round(date.getTime() / 86400000 + 2440587.5 - 2451545 + settings.longitude / 360) - settings.longitude / 360;
  const anomaly = (357.5291 + 0.98560028 * days) % 360;
  const centre = 1.9148 * Math.sin(anomaly * RAD) + 0.02 * Math.sin(2 * anomaly * RAD) + 0.0003 * Math.sin(3 * anomaly * RAD);
  const longitude = (anomaly + centre + 180 + 102.9372) % 360;
  const noon = 2451545 + days + 0.0053 * Math.sin(anomaly * RAD) - 0.0069 * Math.sin(2 * longitude * RAD);
  const declination = Math.asin(Math.sin(longitude * RAD) * Math.sin(23.4397 * RAD));
  const height = (settings.dayIs === "dawn to dusk" ? -6 : -0.833) * RAD;
  const cos = (Math.sin(height) - Math.sin(settings.latitude * RAD) * Math.sin(declination)) / (Math.cos(settings.latitude * RAD) * Math.cos(declination));
  if (cos > 1) return { always: "night", start: 0, end: 0 };
  if (cos < -1) return { always: "day", start: 0, end: 0 };
  const half = Math.acos(cos) / RAD / 360;
  const ms = (julian) => (julian - 2440587.5) * 86400000;
  return { always: null, start: ms(noon - half) + settings.offsetStart * 60000, end: ms(noon + half) + settings.offsetEnd * 60000 };
}

/**
 * Where the widget goes: the corner chosen in the inputs, 40 pixels from the edges.
 * @returns {[number, number]} The place as a fraction of the picture, for overlay.add.
 */
function corner(width, height) {
  const x = settings.position.includes("right") ? settings.streamWidth - width - 40 : 40;
  const y = settings.position.includes("bottom") ? settings.streamHeight - height - 40 : 40;
  return [x / settings.streamWidth, y / settings.streamHeight];
}

const minutes = (ms) => {
  const [t] = local(new Date(ms));
  return t ? t.hour * 60 + t.minute : (Math.floor(ms / 60000) % 1440);
};
const span = (ms) => {
  const m = Math.max(1, Math.round(ms / 60000));
  return m < 60 ? m + " min" : Math.floor(m / 60) + " h " + (m % 60) + " min";
};

// A state, not a pulse: it stays as it is until the next change, so a rule can use it as a condition.
const topic = { "tnsaxis:topic0": "CameraApplicationPlatform", "tnsaxis:topic1": settings.eventName };
const [declared, declareErr] = event.declare({ ...topic, active: false }, false);
if (declareErr) throw new Error(declareErr.message);

let panel = 0;
if (settings.widget) {
  const [added, addErr] = overlay.add(...corner(W, H), W, H);
  if (addErr) throw new Error(addErr.message);
  panel = added;
}

// A filled circle, made of thin rows. `cut` takes another circle out of it, which leaves a crescent.
function disc(cx, cy, r, color, cut) {
  cx = Math.round(cx);
  cy = Math.round(cy);
  r = Math.round(r);
  for (let dy = -r; dy < r; dy += 2) {
    const half = Math.sqrt(Math.max(0, r * r - (dy + 1) * (dy + 1)));
    let right = cx + half;
    if (cut && Math.abs(cy + dy + 1 - cut.y) < cut.r) right = Math.min(right, cut.x - Math.sqrt(cut.r * cut.r - (cy + dy + 1 - cut.y) ** 2));
    if (right > cx - half) overlay.rect(panel, cx - half, cy + dy, right - (cx - half), 2, color, 0);
  }
}

function draw(now, sun, day, next) {
  const box = (x, y, w, h, color) => overlay.rect(panel, x, y, w, h, color, 0);
  overlay.clear(panel);
  box(0, 0, W, H, "#0c0c0ce6");
  overlay.rect(panel, 0, 0, W, H, SEP, 2);
  box(0, 0, 4, H, ACCENT);
  overlay.text(panel, 24, 14, "DAYBREAK · " + settings.place.toUpperCase(), 20, SEC);
  overlay.text(panel, W - 84, 14, format(new Date(now), "HH:mm"), 20, SEC);
  if (day) {
    disc(64, 88, 18, ACCENT);
    for (let i = 0; i < 8; i++) {
      const dx = Math.cos((i * Math.PI) / 4);
      const dy = Math.sin((i * Math.PI) / 4);
      overlay.line(panel, 64 + dx * 26, 88 + dy * 26, 64 + dx * 36, 88 + dy * 36, ACCENT, 4);
    }
  } else {
    disc(62, 90, 28, "#d1d1d6", { x: 76, y: 78, r: 24 });
    disc(92, 106, 3, TEXT);
    disc(34, 62, 2, TEXT);
  }
  overlay.text(panel, 128, 44, day ? "Day" : "Night", 52, TEXT);
  overlay.text(panel, 130, 118, next ? (day ? "night in " : "day in ") + span(next - now) : "all day long", 18, SEC);

  // One day from midnight to midnight in the camera's local time: the day part lit, a mark at now.
  const left = 24;
  const wide = W - 48;
  box(left, 168, wide, 8, SEP);
  if (sun.always === "day") box(left, 168, wide, 8, ACCENT);
  if (!sun.always) {
    const from = minutes(sun.start);
    const to = minutes(sun.end);
    if (to > from) box(left + (from / 1440) * wide, 168, ((to - from) / 1440) * wide, 8, ACCENT);
    overlay.text(panel, left, 190, (settings.dayIs === "dawn to dusk" ? "DAWN " : "SUNRISE ") + format(new Date(sun.start), "HH:mm"), 16, SEC);
    overlay.text(panel, W - 150, 190, (settings.dayIs === "dawn to dusk" ? "DUSK " : "SUNSET ") + format(new Date(sun.end), "HH:mm"), 16, SEC);
  }
  box(left + (minutes(now) / 1440) * wide - 2, 162, 4, 20, TEXT);
  overlay.show(panel);
}

let last = null;
while (true) {
  const now = Date.now();
  const sun = sunTimes(new Date(now));
  const day = sun.always ? sun.always === "day" : now >= sun.start && now < sun.end;
  // The next change: the end of this day, its start, or the start of tomorrow's.
  let next = 0;
  if (!sun.always) next = day ? sun.end : now < sun.start ? sun.start : sunTimes(new Date(now + 86400000)).start || 0;
  if (day !== last) {
    const failed = event.send(declared, { active: day });
    if (failed) log.error("The event was not sent: " + failed.message);
    else {
      log.info("It is " + (day ? "day" : "night") + " in " + settings.place + (next ? ", until " + format(new Date(next), "HH:mm") : ""));
      last = day;
    }
  }
  if (settings.widget) draw(now, sun, day, next);
  sleep(30000);
}

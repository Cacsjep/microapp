// A weather widget in a corner of the video, in the look of this editor. Runs until you press Stop.
// The weather comes from open-meteo.com every few minutes: the request leaves the camera and carries the coordinates.
import { inputs } from "std/inputs";

// The inputs: change them in the Inputs panel of the editor, not here.
const settings = inputs({
  place: { type: "text", label: "Place", default: "Vienna", required: true, maxLength: 24, help: "The name shown in the widget." },
  latitude: { type: "float", label: "Latitude", default: 48.21, min: -90, max: 90 },
  longitude: { type: "float", label: "Longitude", default: 16.37, min: -180, max: 180 },
  refreshMinutes: { type: "int", label: "Refresh", default: 15, min: 5, max: 720, unit: "min", help: "How often the weather is asked for." },
  position: { type: "corner", label: "Position", default: "top right", group: "Widget" },
  streamWidth: { type: "int", label: "Stream width", default: 1920, min: 320, max: 7680, unit: "px", group: "Widget", help: "The stream you watch: the widget is drawn in its pixels." },
  streamHeight: { type: "int", label: "Stream height", default: 1080, min: 240, max: 4320, unit: "px", group: "Widget" },
});

const W = 440;
const H = 318;
const TEXT = "#ffffff";
const SEC = "#a1a1a8";
const SEP = "#3a3a3c";
const ACCENT = "#ffcc33";
const BLUE = "#64d2ff";
const CLOUD = "#d1d1d6";
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/**
 * Where the widget goes: the corner chosen in the inputs, 40 pixels from the edges.
 * @returns {[number, number]} The place as a fraction of the picture, for overlay.add.
 */
function corner(width, height) {
  const x = settings.position.includes("right") ? settings.streamWidth - width - 40 : 40;
  const y = settings.position.includes("bottom") ? settings.streamHeight - height - 40 : 40;
  return [x / settings.streamWidth, y / settings.streamHeight];
}

const [added, addErr] = overlay.add(...corner(W, H), W, H);
if (addErr) throw new Error(addErr.message);
const panel = added;

// The weather codes of the service (WMO), as a word and a picture.
function condition(code) {
  if (code === 0) return ["Clear", "sun"];
  if (code <= 2) return [code === 1 ? "Mostly clear" : "Partly cloudy", "partly"];
  if (code === 3) return ["Overcast", "cloud"];
  if (code <= 48) return ["Fog", "fog"];
  if (code <= 57) return ["Drizzle", "rain"];
  if (code <= 67) return ["Rain", "rain"];
  if (code <= 77) return ["Snow", "snow"];
  if (code <= 82) return ["Showers", "rain"];
  if (code <= 86) return ["Snow showers", "snow"];
  return ["Thunderstorm", "storm"];
}

// A filled circle, made of thin rows.
function disc(cx, cy, r, color) {
  cx = Math.round(cx);
  cy = Math.round(cy);
  r = Math.round(r);
  for (let dy = -r; dy < r; dy += 2) {
    const half = Math.sqrt(Math.max(0, r * r - (dy + 1) * (dy + 1)));
    overlay.rect(panel, cx - half, cy + dy, 2 * half, 2, color, 0);
  }
}

// A picture in a square of `s` pixels at (x, y).
function icon(kind, x, y, s) {
  const line = (x1, y1, x2, y2, color) => overlay.line(panel, x + x1 * s, y + y1 * s, x + x2 * s, y + y2 * s, color, Math.max(2, s / 16));
  const sun = (cx, cy, r) => {
    disc(x + cx * s, y + cy * s, r * s, ACCENT);
    for (let i = 0; i < 8; i++) {
      const dx = Math.cos((i * Math.PI) / 4);
      const dy = Math.sin((i * Math.PI) / 4);
      line(cx + dx * r * 1.45, cy + dy * r * 1.45, cx + dx * r * 2, cy + dy * r * 2, ACCENT);
    }
  };
  const cloud = (top) => {
    disc(x + 0.3 * s, y + (top + 0.3) * s, 0.14 * s, CLOUD);
    disc(x + 0.52 * s, y + (top + 0.2) * s, 0.2 * s, CLOUD);
    disc(x + 0.74 * s, y + (top + 0.3) * s, 0.14 * s, CLOUD);
    overlay.rect(panel, x + 0.3 * s, y + (top + 0.3) * s, 0.44 * s, 0.14 * s, CLOUD, 0);
  };
  if (kind === "sun") sun(0.5, 0.5, 0.2);
  if (kind === "partly") {
    sun(0.34, 0.32, 0.14);
    cloud(0.36);
  }
  if (kind === "cloud") cloud(0.22);
  if (kind === "fog") for (const fy of [0.3, 0.5, 0.7]) line(0.12, fy, 0.88, fy, CLOUD);
  if (kind === "rain" || kind === "snow" || kind === "storm") cloud(0.06);
  if (kind === "rain") for (const rx of [0.34, 0.54, 0.74]) line(rx, 0.64, rx - 0.08, 0.88, BLUE);
  if (kind === "snow") for (const sx of [0.3, 0.52, 0.74]) disc(x + sx * s, y + 0.76 * s, Math.max(2, 0.05 * s), TEXT);
  if (kind === "storm") {
    line(0.56, 0.58, 0.44, 0.76, ACCENT);
    line(0.44, 0.76, 0.6, 0.76, ACCENT);
    line(0.6, 0.76, 0.46, 0.96, ACCENT);
  }
}

function frame() {
  overlay.clear(panel);
  overlay.rect(panel, 0, 0, W, H, "#0c0c0ce6", 0);
  overlay.rect(panel, 0, 0, W, H, SEP, 2);
  overlay.rect(panel, 0, 0, 4, H, ACCENT, 0);
  overlay.text(panel, 24, 14, settings.place.toUpperCase(), 20, SEC);
}

function draw(data) {
  const now = data.current;
  const [word, kind] = condition(now.weather_code);
  frame();
  overlay.text(panel, W - 84, 14, now.time.slice(11, 16), 20, SEC);
  icon(kind, 24, 50, 96);
  overlay.text(panel, 140, 44, Math.round(now.temperature_2m) + "°", 72, TEXT);
  overlay.text(panel, 268, 62, word, 24, TEXT);
  overlay.text(panel, 268, 96, "feels like " + Math.round(now.apparent_temperature) + "°", 18, SEC);
  overlay.text(panel, 24, 158, "WIND", 14, SEC);
  overlay.text(panel, 24, 176, Math.round(now.wind_speed_10m) + " km/h", 22, TEXT);
  overlay.text(panel, 168, 158, "HUMIDITY", 14, SEC);
  overlay.text(panel, 168, 176, now.relative_humidity_2m + " %", 22, TEXT);
  overlay.text(panel, 312, 158, "RAIN TODAY", 14, SEC);
  overlay.text(panel, 312, 176, data.daily.precipitation_sum[0] + " mm", 22, TEXT);
  overlay.rect(panel, 24, 216, W - 48, 1, SEP, 0);
  for (let i = 1; i <= 4; i++) {
    const x = 24 + (i - 1) * 102;
    overlay.text(panel, x, 228, DAYS[new Date(data.daily.time[i] + "T12:00:00").getDay()].toUpperCase(), 14, SEC);
    icon(condition(data.daily.weather_code[i])[1], x + 44, 222, 34);
    overlay.text(panel, x, 262, Math.round(data.daily.temperature_2m_max[i]) + "°", 22, TEXT);
    overlay.text(panel, x + 44, 265, Math.round(data.daily.temperature_2m_min[i]) + "°", 18, SEC);
  }
  overlay.show(panel);
}

function fetchWeather() {
  const url = "https://api.open-meteo.com/v1/forecast?latitude=" + settings.latitude + "&longitude=" + settings.longitude
    + "&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code"
    + "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum&forecast_days=5&timezone=auto";
  const [res, err] = http.get(url, { Accept: "application/json" });
  if (err) return [null, err.message];
  if (res.status !== 200) return [null, "the server answered " + res.status];
  const data = JSON.parse(res.body);
  return data.current && data.daily ? [data, null] : [null, "the answer has no weather in it"];
}

let shown = false;
while (true) {
  const [data, problem] = fetchWeather();
  if (data) {
    draw(data);
    shown = true;
    log.info(settings.place + ": " + data.current.temperature_2m + "°, " + condition(data.current.weather_code)[0]);
  } else {
    log.warn("No weather: " + problem);
    if (!shown) {
      frame();
      overlay.text(panel, 24, 60, "No weather data yet", 24, TEXT);
      overlay.show(panel);
    }
  }
  sleep((data ? settings.refreshMinutes : 1) * 60000);
}

// A banner across the video with one line of text: a fixed text, or one that is fetched from an address again and again. Runs until you press Stop.
// With an address, the request leaves the camera and goes to that address. With a fixed text nothing leaves the camera.
import { format } from "std/time";
import { inputs } from "std/inputs";

// The inputs: change them in the Inputs panel of the editor, not here.
const settings = inputs({
  text: { type: "text", label: "Text", default: "", maxLength: 200, help: "A fixed text. Leave it empty to fetch the text from the address." },
  url: { type: "url", label: "Address", default: "https://www.google.at", help: "A web page gives its title, JSON the field named below, plain text its first line." },
  field: { type: "text", label: "JSON field", default: "text", maxLength: 60, help: "For a JSON answer: the name of the field with the text." },
  refreshMinutes: { type: "int", label: "Refresh", default: 5, min: 1, max: 720, unit: "min", help: "How often the text is fetched." },
  label: { type: "text", label: "Label", default: "INFO", maxLength: 12, group: "Banner", help: "The word in the box on the left." },
  position: { type: "select", label: "Position", default: "bottom", options: ["top", "bottom"], group: "Banner" },
  streamWidth: { type: "int", label: "Stream width", default: 1920, min: 320, max: 7680, unit: "px", group: "Banner", help: "The stream you watch: the banner is drawn in its pixels." },
  streamHeight: { type: "int", label: "Stream height", default: 1080, min: 240, max: 4320, unit: "px", group: "Banner" },
});

const W = settings.streamWidth - 80;
const H = 64;
const WHITE = "#ffffff";
const SEC = "#a1a1a8";
const SEP = "#3a3a3c";
const ACCENT = "#ffcc33";
const LABEL_WIDTH = 36 + settings.label.length * 15;

const [added, addErr] = overlay.add(40 / settings.streamWidth, (settings.position === "top" ? 40 : settings.streamHeight - H - 40) / settings.streamHeight, W, H);
if (addErr) throw new Error(addErr.message);
const panel = added;

// The line to show, out of whatever the address answers.
function fetchText() {
  const [res, err] = http.get(settings.url, { "User-Agent": "Mozilla/5.0", Accept: "application/json, text/plain, text/html" });
  if (err) return [null, err.message];
  if (res.status !== 200) return [null, "the server answered " + res.status];
  const body = res.body.trim();
  let text = "";
  if (body.startsWith("{")) {
    try {
      text = String(JSON.parse(body)[settings.field] ?? "");
    } catch {
      text = "";
    }
  } else if (body.startsWith("<")) {
    text = (/<title[^>]*>([^<]*)<\/title>/i.exec(body)?.[1] ?? "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
  } else {
    text = body.split("\n")[0];
  }
  text = text.replace(/\s+/g, " ").trim();
  return text ? [text, null] : [null, "the answer has no text in it"];
}

function draw(text) {
  // The width of a text cannot be measured: a long one is cut to what fits for certain.
  const room = Math.floor((W - LABEL_WIDTH - 160) / 15);
  const line = text.length > room ? text.slice(0, room - 1).trimEnd() + "…" : text;
  overlay.clear(panel);
  overlay.rect(panel, 0, 0, W, H, "#0c0c0ce6", 0);
  overlay.rect(panel, 0, 0, W, H, SEP, 2);
  overlay.rect(panel, 0, 0, LABEL_WIDTH, H, ACCENT, 0);
  overlay.text(panel, 18, 18, settings.label, 24, "#000000");
  overlay.text(panel, LABEL_WIDTH + 22, 16, line, 26, WHITE);
  overlay.text(panel, W - 84, 20, format(new Date(), "HH:mm"), 20, SEC);
  overlay.show(panel);
}

let shown = settings.text;
while (true) {
  if (!settings.text) {
    const [text, problem] = fetchText();
    if (text) {
      if (text !== shown) log.info("The banner shows: " + text);
      shown = text;
    } else log.warn("No text from " + settings.url + ": " + problem);
  }
  draw(shown || "No text yet");
  // Redraw every minute for the clock; ask the address only at the pace of the Refresh input.
  for (let minute = 0; minute < settings.refreshMinutes; minute++) {
    sleep(60000);
    draw(shown || "No text yet");
  }
}

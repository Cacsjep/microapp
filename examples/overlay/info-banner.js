// A banner across the video with one line of text: a fixed text, or one that is fetched from an address again and again. Runs until you press Stop.
// With an address, the request leaves the camera and goes to the host in URL. With a fixed text nothing leaves the camera.
import { format } from "std/time";

// ---- Settings ----
const TEXT = ""; // a fixed text. Leave it empty to fetch the text from URL
const URL = "https://www.google.at"; // a web page (its title is shown), JSON (the field named in FIELD) or plain text (its first line)
const FIELD = "text"; // for a JSON answer: the name of the field with the text
const LABEL = "INFO"; // the word in the box on the left
const REFRESH_MINUTES = 5; // how often the text is fetched
const POSITION = "bottom"; // "top" or "bottom"
const STREAM = { width: 1920, height: 1080 }; // the stream you watch: the banner is drawn in its pixels
// ---- End of settings ----

const W = STREAM.width - 80;
const H = 64;
const WHITE = "#ffffff";
const SEC = "#a1a1a8";
const SEP = "#3a3a3c";
const ACCENT = "#ffcc33";
const LABEL_WIDTH = 36 + LABEL.length * 15;

const [added, addErr] = overlay.add(40 / STREAM.width, (POSITION === "top" ? 40 : STREAM.height - H - 40) / STREAM.height, W, H);
if (addErr) throw new Error(addErr.message);
const panel = added;

// The line to show, out of whatever the address answers.
function fetchText() {
  const [res, err] = http.get(URL, { "User-Agent": "Mozilla/5.0", Accept: "application/json, text/plain, text/html" });
  if (err) return [null, err.message];
  if (res.status !== 200) return [null, "the server answered " + res.status];
  const body = res.body.trim();
  let text = "";
  if (body.startsWith("{")) {
    try {
      text = String(JSON.parse(body)[FIELD] ?? "");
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
  overlay.text(panel, 18, 18, LABEL, 24, "#000000");
  overlay.text(panel, LABEL_WIDTH + 22, 16, line, 26, WHITE);
  overlay.text(panel, W - 84, 20, format(new Date(), "HH:mm"), 20, SEC);
  overlay.show(panel);
}

let shown = TEXT;
while (true) {
  if (!TEXT) {
    const [text, problem] = fetchText();
    if (text) {
      if (text !== shown) log.info("The banner shows: " + text);
      shown = text;
    } else log.warn("No text from " + URL + ": " + problem);
  }
  draw(shown || "No text yet");
  // Redraw every minute for the clock; ask the address only every REFRESH_MINUTES.
  for (let minute = 0; minute < REFRESH_MINUTES; minute++) {
    sleep(60000);
    draw(shown || "No text yet");
  }
}

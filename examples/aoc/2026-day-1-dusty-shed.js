// Advent of Code 2026, day 1 ("Dusty Shed"), part one, solved on the camera and drawn into its video. Needs your puzzle input in the file named in INPUT.
// ---- Settings ----
const INPUT = "data/input.txt"; // the file with your puzzle input
const HOLD_SECONDS = 20; // how long the result stays in the video before the script ends
const POSITION = "top left"; // "top left", "top right", "bottom left" or "bottom right"
const STREAM = { width: 1920, height: 1080 }; // the stream you watch: the panel is drawn in its pixels
// ---- End of settings ----

const [text, readErr] = files.read(INPUT);
if (readErr) throw new Error(readErr.message);
const ids = text.split(/\s+/).filter(Boolean);

const W = 1000;
const H = 600;
const YELLOW = "#ffcc33";
const WHITE = "#ffffff";
const GREY = "#a1a1a8";
// Where the panel goes: the corner named in POSITION, 40 pixels from the edges.
function corner(width, height) {
  const x = POSITION.includes("right") ? STREAM.width - width - 40 : 40;
  const y = POSITION.includes("bottom") ? STREAM.height - height - 40 : 40;
  return [x / STREAM.width, y / STREAM.height];
}

const [added, addErr] = overlay.add(...corner(W, H), W, H);
if (addErr) throw new Error(addErr.message);
const panel = added;

const counts = new Map();
const ranking = () => [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0]);

function draw(done, answer) {
  const rows = ranking().slice(0, 10);
  overlay.clear(panel);
  overlay.rect(panel, 0, 0, W, H, "#000000d0", 0);
  overlay.rect(panel, 0, 0, W, H, YELLOW, 3);
  overlay.text(panel, 28, 20, "Advent of Code 2026, day 1: Dusty Shed", 34, WHITE);
  overlay.text(panel, 28, 66, "solved on this camera by a Micro Services script", 20, GREY);
  overlay.text(panel, 28, 104, "containers scanned: " + done + " of " + ids.length, 22, WHITE);
  overlay.rect(panel, 28, 140, W - 56, 6, "#3a3a3c", 0);
  overlay.rect(panel, 28, 140, Math.round(((W - 56) * done) / ids.length), 6, YELLOW, 0);
  rows.forEach(([id, count], i) => {
    const y = 168 + i * 34;
    const color = i < 3 ? YELLOW : WHITE;
    const length = Math.max(4, Math.round((count / rows[0][1]) * (W - 330)));
    overlay.text(panel, 28, y, id, 24, color);
    overlay.rect(panel, 150, y + 3, length, 22, i < 3 ? YELLOW : "#48484a", 0);
    overlay.text(panel, 162 + length, y, String(count), 22, i < 3 ? YELLOW : GREY);
  });
  if (answer) {
    overlay.rect(panel, 28, H - 78, W - 56, 2, YELLOW, 0);
    overlay.text(panel, 28, H - 62, rows.slice(0, 3).map((row) => row[0]).join(" x ") + " = " + answer, 42, YELLOW);
  }
  overlay.show(panel);
}

const step = Math.ceil(ids.length / 60);
for (let done = 0; done < ids.length; ) {
  for (const id of ids.slice(done, done + step)) counts.set(id, (counts.get(id) || 0) + 1);
  done = Math.min(ids.length, done + step);
  draw(done);
  sleep(120);
}

const answer = ranking().slice(0, 3).reduce((product, [id]) => product * BigInt(id), 1n).toString();
log.info("Answer for part one: " + answer);
draw(ids.length, answer);
sleep(HOLD_SECONDS * 1000);

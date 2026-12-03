// Advent of Code 2026, day 2 ("Fulminating Farmland"), part one, solved on the camera and drawn into its video. Needs your puzzle input in the file named in INPUT.
// ---- Settings ----
const INPUT = "data/input.txt"; // the file with your puzzle input
const HOLD_SECONDS = 20; // how long the result stays in the video before the script ends
const POSITION = "top left"; // "top left", "top right", "bottom left" or "bottom right"
const STREAM = { width: 1920, height: 1080 }; // the stream you watch: the panel is drawn in its pixels
// ---- End of settings ----

const [text, readErr] = files.read(INPUT);
if (readErr) throw new Error(readErr.message);
const CYCLE = "roygbv";
const program = [...text].filter((letter) => CYCLE.includes(letter));

const W = 1000;
const H = 600;
const COLORS = ["#ff453a", "#ff9f0a", "#ffd60a", "#30d158", "#0a84ff", "#bf5af2"];
const NAMES = ["red", "orange", "yellow", "green", "blue", "violet"];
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

const travelled = [0, 0, 0, 0, 0, 0];
let total = 0;

function draw(done, finished) {
  overlay.clear(panel);
  overlay.rect(panel, 0, 0, W, H, "#000000d0", 0);
  overlay.rect(panel, 0, 0, W, H, YELLOW, 3);
  overlay.text(panel, 28, 20, "Advent of Code 2026, day 2: Fulminating Farmland", 34, WHITE);
  overlay.text(panel, 28, 66, "solved on this camera by a Micro Services script", 20, GREY);
  overlay.text(panel, 28, 104, "instructions run: " + done + " of " + program.length, 22, WHITE);
  overlay.rect(panel, 28, 140, W - 56, 6, "#3a3a3c", 0);
  overlay.rect(panel, 28, 140, Math.round(((W - 56) * done) / program.length), 6, YELLOW, 0);

  // The field: 30 waypoints around the robot, the ones behind it lit, the ones ahead dimmed.
  const first = total - (total % 30);
  for (let i = 0; i < 30; i++) {
    const x = 28 + i * 31.5;
    overlay.rect(panel, x, 172, 28, 28, COLORS[i % 6] + (first + i <= total ? "" : "50"), 0);
    if (first + i === total) {
      overlay.rect(panel, x - 4, 168, 36, 36, WHITE, 3);
      overlay.rect(panel, x + 6, 210, 16, 5, WHITE, 0);
    }
  }
  overlay.text(panel, 28, 224, "the robot stands on " + NAMES[total % 6] + ", waypoint " + total, 20, GREY);

  const longest = Math.max(1, ...travelled);
  NAMES.forEach((name, i) => {
    const y = 270 + i * 38;
    const length = Math.max(4, Math.round((travelled[i] / longest) * (W - 330)));
    overlay.text(panel, 28, y, "to " + name, 24, COLORS[i]);
    overlay.rect(panel, 170, y + 3, length, 22, COLORS[i], 0);
    overlay.text(panel, 182 + length, y, String(travelled[i]), 22, GREY);
  });

  overlay.rect(panel, 28, H - 78, W - 56, 2, finished ? YELLOW : "#3a3a3c", 0);
  overlay.text(panel, 28, H - 62, "distance travelled = " + total, 42, finished ? YELLOW : WHITE);
  overlay.show(panel);
}

const step = Math.ceil(program.length / 60);
for (let done = 0; done < program.length; ) {
  for (const letter of program.slice(done, done + step)) {
    const target = CYCLE.indexOf(letter);
    const distance = (target - (total % 6) + 6) % 6 || 6;
    travelled[target] += distance;
    total += distance;
  }
  done = Math.min(program.length, done + step);
  draw(done, done === program.length);
  sleep(120);
}

log.info("Answer for part one: " + total);
sleep(HOLD_SECONDS * 1000);

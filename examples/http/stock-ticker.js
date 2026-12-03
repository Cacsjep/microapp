// Four stocks or indices in a corner of the video: price, change of the day and the last month as a line. Runs until you press Stop.
// The prices come from an unofficial address of Yahoo Finance, which can change or stop: the request leaves the camera and carries the symbols.
// Prices are delayed and only for looking at.
import { format } from "std/time";

// ---- Settings ----
const SYMBOLS = [
  { symbol: "NVDA", name: "NVIDIA" },
  { symbol: "^GSPC", name: "S&P 500" },
  { symbol: "AAPL", name: "Apple" },
  { symbol: "MSFT", name: "Microsoft" },
]; // one to six entries, with the symbols of finance.yahoo.com
const REFRESH_MINUTES = 5; // how often the prices are asked for
const POSITION = "bottom right"; // "top left", "top right", "bottom left" or "bottom right"
const STREAM = { width: 1920, height: 1080 }; // the stream you watch: the widget is drawn in its pixels
// ---- End of settings ----

const ROW = 62;
const W = 460;
const H = 58 + SYMBOLS.length * ROW;
const TEXT = "#ffffff";
const SEC = "#a1a1a8";
const SEP = "#3a3a3c";
const ACCENT = "#ffcc33";
const UP = "#30d158";
const DOWN = "#ff6961";

// Where the widget goes: the corner named in POSITION, 40 pixels from the edges.
function corner(width, height) {
  const x = POSITION.includes("right") ? STREAM.width - width - 40 : 40;
  const y = POSITION.includes("bottom") ? STREAM.height - height - 40 : 40;
  return [x / STREAM.width, y / STREAM.height];
}

const [added, addErr] = overlay.add(...corner(W, H), W, H);
if (addErr) throw new Error(addErr.message);
const panel = added;

// One symbol: its price, the change of the day in percent and the closing prices of the last month.
function quote(symbol) {
  const url = "https://query1.finance.yahoo.com/v8/finance/chart/" + encodeURIComponent(symbol) + "?interval=1d&range=1mo";
  const [res, err] = http.get(url, { "User-Agent": "Mozilla/5.0", Accept: "application/json" });
  if (err) return [null, err.message];
  if (res.status !== 200) return [null, "the server answered " + res.status];
  const result = JSON.parse(res.body).chart?.result?.[0];
  if (!result || typeof result.meta?.regularMarketPrice !== "number") return [null, "the answer has no price in it"];
  const closes = (result.indicators?.quote?.[0]?.close || []).filter((value) => typeof value === "number");
  const before = closes.length > 1 ? closes[closes.length - 2] : result.meta.regularMarketPrice;
  const change = result.meta.regularMarketChangePercent ?? ((result.meta.regularMarketPrice - before) / before) * 100;
  return [{ price: result.meta.regularMarketPrice, change, closes }, null];
}

const quotes = new Map();

function draw() {
  overlay.clear(panel);
  overlay.rect(panel, 0, 0, W, H, "#0c0c0ce6", 0);
  overlay.rect(panel, 0, 0, W, H, SEP, 2);
  overlay.rect(panel, 0, 0, 4, H, ACCENT, 0);
  overlay.text(panel, 24, 14, "MARKETS", 20, SEC);
  overlay.text(panel, W - 84, 14, format(new Date(), "HH:mm"), 20, SEC);
  SYMBOLS.forEach((entry, i) => {
    const y = 52 + i * ROW;
    const q = quotes.get(entry.symbol);
    overlay.rect(panel, 24, y, W - 48, 1, SEP, 0);
    overlay.text(panel, 24, y + 8, entry.name, 22, TEXT);
    overlay.text(panel, 24, y + 36, entry.symbol, 14, SEC);
    if (!q) {
      overlay.text(panel, 180, y + 18, "no data", 18, SEC);
      return;
    }
    const color = q.change >= 0 ? UP : DOWN;
    // The last month as a line, 110 pixels wide and 34 high.
    const low = Math.min(...q.closes);
    const high = Math.max(...q.closes);
    for (let n = 1; n < q.closes.length; n++) {
      const at = (k) => [180 + (k / (q.closes.length - 1)) * 110, y + 48 - ((q.closes[k] - low) / (high - low || 1)) * 34];
      overlay.line(panel, ...at(n - 1), ...at(n), color, 2);
    }
    overlay.text(panel, 312, y + 6, q.price.toFixed(2), 24, TEXT);
    overlay.text(panel, 312, y + 36, (q.change >= 0 ? "+" : "") + q.change.toFixed(2) + " %", 16, color);
  });
  overlay.show(panel);
}

while (true) {
  let failed = 0;
  for (const entry of SYMBOLS) {
    const [q, problem] = quote(entry.symbol);
    if (q) quotes.set(entry.symbol, q);
    else {
      failed++;
      log.warn("No price for " + entry.symbol + ": " + problem);
    }
  }
  draw();
  if (!failed) log.info(SYMBOLS.map((entry) => entry.name + " " + quotes.get(entry.symbol).price.toFixed(2)).join(", "));
  sleep((failed === SYMBOLS.length ? 1 : REFRESH_MINUTES) * 60000);
}

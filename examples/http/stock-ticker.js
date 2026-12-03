// Up to six stocks or indices in a corner of the video: price, change of the day and the last month as a line. Runs until you press Stop.
// The prices come from an unofficial address of Yahoo Finance, which can change or stop: the request leaves the camera and carries the symbols.
// Prices are delayed and only for looking at.
import { format } from "std/time";
import { inputs } from "std/inputs";

// The inputs: change them in the Inputs panel of the editor, not here.
const settings = inputs({
  symbols: { type: "text", label: "Symbols", default: "NVDA=NVIDIA, ^GSPC=S&P 500, AAPL=Apple, MSFT=Microsoft", required: true, maxLength: 200, help: "One to six symbols of finance.yahoo.com, with commas between them. A name after = is shown beside the symbol." },
  refreshMinutes: { type: "int", label: "Refresh", default: 5, min: 1, max: 720, unit: "min", help: "How often the prices are asked for." },
  position: { type: "corner", label: "Position", default: "bottom right", group: "Widget" },
  streamWidth: { type: "int", label: "Stream width", default: 1920, min: 320, max: 7680, unit: "px", group: "Widget", help: "The stream you watch: the widget is drawn in its pixels." },
  streamHeight: { type: "int", label: "Stream height", default: 1080, min: 240, max: 4320, unit: "px", group: "Widget" },
});

// "NVDA=NVIDIA, AAPL" gives { symbol: "NVDA", name: "NVIDIA" } and { symbol: "AAPL", name: "AAPL" }.
const SYMBOLS = settings.symbols
  .split(",")
  .map((part) => part.split("="))
  .map(([symbol, name]) => ({ symbol: symbol.trim(), name: (name ?? symbol).trim() }))
  .filter((entry) => entry.symbol)
  .slice(0, 6);
if (SYMBOLS.length === 0) throw new Error("The input Symbols has no symbol in it");

const ROW = 62;
const W = 460;
const H = 58 + SYMBOLS.length * ROW;
const TEXT = "#ffffff";
const SEC = "#a1a1a8";
const SEP = "#3a3a3c";
const ACCENT = "#ffcc33";
const UP = "#30d158";
const DOWN = "#ff6961";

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
      /** @returns {[number, number]} */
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
  sleep((failed === SYMBOLS.length ? 1 : settings.refreshMinutes) * 60000);
}

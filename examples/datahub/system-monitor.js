// How busy the camera is: processor and memory in a corner of the video, with the last minutes as a chart. Runs until you press Stop.
// It also writes a warning to the output when a limit is passed, so it is useful without the widget too.
// The numbers come from the camera's own Device Data Hub. Nothing leaves the camera.
import { inputs } from "std/inputs";

// The inputs: change them in the Inputs panel of the editor, not here.
const settings = inputs({
  warnCpu: { type: "int", label: "Warn above, processor", default: 90, min: 1, max: 100, unit: "%", help: "A warning is logged when the value goes above this limit." },
  warnMemory: { type: "int", label: "Warn above, memory", default: 90, min: 1, max: 100, unit: "%" },
  widget: { type: "bool", label: "Show the widget", default: true, group: "Widget", help: "Off: only the warnings, nothing is drawn into the video." },
  position: { type: "corner", label: "Position", default: "bottom left", group: "Widget" },
  streamWidth: { type: "int", label: "Stream width", default: 1920, min: 320, max: 7680, unit: "px", group: "Widget", help: "The stream you watch: the widget is drawn in its pixels." },
  streamHeight: { type: "int", label: "Stream height", default: 1080, min: 240, max: 4320, unit: "px", group: "Widget" },
});
const WARN_ABOVE = { cpu: settings.warnCpu, memory: settings.warnMemory };

const W = 440;
const H = 286;
const TEXT = "#ffffff";
const SEC = "#a1a1a8";
const SEP = "#3a3a3c";
const ACCENT = "#ffcc33";
const ORANGE = "#ff9f0a";
const RED = "#ff6961";
const HISTORY = 98; // samples in the chart, one bar each

/**
 * Where the widget goes: the corner chosen in the inputs, 40 pixels from the edges.
 * @returns {[number, number]} The place as a fraction of the picture, for overlay.add.
 */
function corner(width, height) {
  const x = settings.position.includes("right") ? settings.streamWidth - width - 40 : 40;
  const y = settings.position.includes("bottom") ? settings.streamHeight - height - 40 : 40;
  return [x / settings.streamWidth, y / settings.streamHeight];
}

const subscribe = (topic) => {
  const [sub, err] = datahub.subscribe(topic);
  if (err) throw new Error(topic + ": " + err.message);
  return sub;
};
const cpuSub = subscribe("com.axis.device.cpu.utilization.v1");
const memorySub = subscribe("com.axis.device.memory.utilization.v1");
const uptimeSub = subscribe("com.axis.device.uptime.v1");

let panel = 0;
if (settings.widget) {
  const [added, addErr] = overlay.add(...corner(W, H), W, H);
  if (addErr) throw new Error(addErr.message);
  panel = added;
}
const [model] = param.get("root.Brand.ProdShortName");

const level = (percent) => (percent > 90 ? RED : percent > 75 ? ORANGE : ACCENT);
const history = [];
let cpu = null;
let memory = null;
let uptime = 0;

function draw() {
  const box = (x, y, w, h, color) => overlay.rect(panel, x, y, w, h, color, 0);
  const bar = (x, y, w, percent) => {
    box(x, y, w, 8, SEP);
    box(x, y, Math.max(2, (w * percent) / 100), 8, level(percent));
  };
  overlay.clear(panel);
  box(0, 0, W, H, "#0c0c0ce6");
  overlay.rect(panel, 0, 0, W, H, SEP, 2);
  box(0, 0, 4, H, ACCENT);
  overlay.text(panel, 24, 14, "SYSTEM" + (model ? " · " + model.toUpperCase() : ""), 20, SEC);
  if (uptime) overlay.text(panel, W - 150, 16, "UP " + Math.floor(uptime / 86400) + " D " + Math.floor((uptime % 86400) / 3600) + " H", 16, SEC);

  overlay.text(panel, 24, 52, "PROCESSOR", 14, SEC);
  overlay.text(panel, 24, 70, cpu ? cpu.total_utilization + " %" : "...", 44, TEXT);
  overlay.text(panel, 232, 52, "MEMORY", 14, SEC);
  overlay.text(panel, 232, 70, memory ? memory.mem_used_pct + " %" : "...", 44, TEXT);
  if (cpu) {
    bar(24, 134, 184, cpu.total_utilization);
    // One small bar per core.
    const cores = cpu.core_utilization || [];
    const wide = (184 - (cores.length - 1) * 4) / (cores.length || 1);
    cores.forEach((percent, i) => {
      box(24 + i * (wide + 4), 150, wide, 4, SEP);
      box(24 + i * (wide + 4), 150, Math.max(1, (wide * percent) / 100), 4, level(percent));
    });
  }
  if (memory) {
    bar(232, 134, 184, memory.mem_used_pct);
    overlay.text(panel, 232, 150, Math.round(memory.mem_used_KiB / 1024) + " of " + Math.round(memory.mem_total_KiB / 1024) + " MB", 14, SEC);
  }

  // The processor over time: the newest sample on the right.
  overlay.text(panel, 24, 180, "PROCESSOR OVER TIME", 14, SEC);
  box(24, 262, W - 48, 1, SEP);
  history.forEach((percent, i) => {
    const tall = Math.max(1, (percent / 100) * 56);
    box(W - 24 - (history.length - i) * 4, 262 - tall, 3, tall, level(percent));
  });
  overlay.show(panel);
}

const warned = { cpu: false, memory: false };
function check(name, percent) {
  if (percent > WARN_ABOVE[name] && !warned[name]) log.warn(name + " is at " + percent + " %, above the limit of " + WARN_ABOVE[name] + " %");
  if (percent <= WARN_ABOVE[name] && warned[name]) log.info(name + " is back at " + percent + " %");
  warned[name] = percent > WARN_ABOVE[name];
}

const latest = (sub, ms) => {
  const [message] = datahub.wait(sub, ms);
  return message ? JSON.parse(message.data) : null;
};

while (true) {
  // The camera publishes a new processor value every few seconds: wait for it, then take what else has come.
  const nextCpu = latest(cpuSub, 5000);
  if (nextCpu) {
    cpu = nextCpu;
    history.push(cpu.total_utilization);
    if (history.length > HISTORY) history.shift();
    check("cpu", cpu.total_utilization);
  }
  const nextMemory = latest(memorySub, 0);
  if (nextMemory) {
    memory = nextMemory;
    check("memory", memory.mem_used_pct);
  }
  const nextUptime = latest(uptimeSub, 0);
  if (nextUptime) uptime = nextUptime.uptime;
  if (settings.widget) draw();
}

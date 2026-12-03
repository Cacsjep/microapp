// The instructions for an AI assistant that writes services: one Markdown text, built from the sources of the
// repository at build time, so the reference in it is always the one of the code. Served as llms.txt and as SKILL.md.
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(process.cwd(), '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8').replace(/\r\n/g, '\n').trim();

// The public face of a library: the comment at the top of the file and, for every export, its JSDoc and first line.
function library(name: string): string {
	const text = read(`stdlib/${name}`);
	const head = /^(?:\/\/.*\n)+/.exec(text)?.[0] ?? '';
	const parts = [...text.matchAll(/(\/\*\*(?:[^*]|\*(?!\/))*\*\/)\s*\n(export (?:async )?(?:function|const) [^\n]*)/g)].map((m) => `${m[1]}\n${m[2].replace(/\s*\{\s*$/, ';')}`);
	return `${head}\n${parts.join('\n\n')}`;
}

const GUIDE = `# Writing a service for Micro Services

Micro Services is an app (ACAP) for Axis cameras with AXIS OS 12 or later. It has a code editor in the browser and
runs the user's JavaScript on the camera, in a sandbox. A "service" is one script file that does a job, for example
draws a weather widget into the video or sends an event at sunrise. This text is all you need to write one.

When you are asked for a service, answer with one complete \`.js\` file. The user saves it in the editor (or uploads
it in the file panel) and presses Run, or starts it as a background script so it runs without the editor and starts
with the camera. Up to ten background scripts run at the same time.

## The runtime

- The engine is QuickJS in WebAssembly: modern JavaScript (ES2023), no Node.js and no browser. There is no \`require\`,
  \`fetch\`, \`process\`, \`fs\`, \`window\` or npm package. Everything a script can reach is listed below.
- A script is an ES module. Top-level \`await\` is not needed: calls block. Top-level \`return\` is a syntax error, so
  use if/else or a function.
- \`sleep(ms)\` pauses the script. \`setTimeout\`, \`setInterval\`, \`clearTimeout\`, \`clearInterval\` exist. A script
  runs until it ends and no timer is pending, or until Stop. A service usually ends in \`while (true) { ...; sleep(...) }\`.
- \`log.info\`, \`log.warn\`, \`log.error\` (and \`console.log\` and friends) write to the output pane.
- \`new Date()\` is always UTC: the engine has no time zone data. For the camera's local time import \`now\`,
  \`local\` and \`format\` from \`"std/time"\`.
- Limits: 32 MB of memory per script. The camera runs JavaScript about 12 times slower than a PC, so avoid
  byte-by-byte loops over large data; built-ins such as JSON.parse, indexOf and fill are fast.
- What a script made is cleaned up when it ends: overlays leave the video, subscriptions and event declarations end.

## Errors: the pair, never an exception

A package call that can fail never throws. It returns the value and the error together:

\`\`\`js
const [model, err] = param.get("root.Brand.ProdShortName"); // has a value: [value, err]
if (err) throw new Error(err.message);                      // err is null or { code, message }
const failed = overlay.show(id);                            // has no value: only err
\`\`\`

Check \`err\` before you use the value. A wrong argument type is a bug in the script and throws a TypeError. In a
service that runs for days, log a failed call and try again later instead of throwing.

## The packages

These are global objects, no import: \`param\`, \`log\`, \`vapix\`, \`storage\`, \`overlay\`, \`datahub\`, \`event\`, \`vdo\`,
\`kv\`, \`files\`, \`http\`. Their definition follows as WIT. Read it like this:

- \`get-bytes\` in WIT is \`getBytes\` in a script; record fields such as \`timeout-ms\` are \`timeoutMs\`.
- \`result<T, error>\` is the pair \`[value, err]\`; \`result<_, error>\` is only \`err\`.
- \`option<T>\` may be left out or null; \`list<u8>\` is a Uint8Array; a record is a plain object.
- A list of key and value pairs (\`headers\`, \`values\`) is written as a plain object.
- Every function has one \`@example\` line in its comment: follow it.

## The libraries

Libraries are imported: \`import { format } from "std/time"\`. They are \`std/inputs\`, \`std/draw\`, \`std/scene\`,
\`std/geometry\`, \`std/vapix\`, \`std/time\`, \`std/xml\`, \`std/csv\`, \`std/encoding\`, \`std/recordings\` and \`std/test\`. Their functions follow with their JSDoc.
A user's own files import each other with relative paths: \`import { helper } from "./helper.js"\`.

## How a service looks

Follow these conventions, so that all services feel the same:

1. The file starts with one to three comment lines: what it does, how it ends ("Runs until you press Stop."), and
   what leaves the camera (which host is called and what is sent), or that nothing does.
2. Then the inputs: everything a user may want to change, declared once with \`inputs\` from \`"std/inputs"\`.
   The editor shows them as fields in its Inputs panel and saves the values on the camera, so a user never has
   to touch the code. Give every input a \`label\` and a \`default\` that works, a \`help\` line where the label
   is not enough, limits (\`min\`, \`max\`, \`required\`) and a \`unit\`. Put the inputs of the widget in the
   group "Widget". The types are text, int, float, bool, select, corner (the four corners of the picture, for the place of a
   widget), color, password, url, time, and line and area, which the user draws on the live view.
   Write the object with plain values only (no variables, no calculations): the editor reads it from the source.

\`\`\`js
import { inputs } from "std/inputs";

// The inputs: change them in the Inputs panel of the editor, not here.
const settings = inputs({
  place: { type: "text", label: "Place", default: "Vienna", required: true, help: "The name shown in the widget." },
  refreshMinutes: { type: "int", label: "Refresh", default: 15, min: 5, max: 720, unit: "min" },
  widget: { type: "bool", label: "Show the widget", default: true, group: "Widget" },
  position: { type: "corner", label: "Position", default: "top right", group: "Widget" },
  streamWidth: { type: "int", label: "Stream width", default: 1920, min: 320, max: 7680, unit: "px", group: "Widget", help: "The stream you watch: the widget is drawn in its pixels." },
  streamHeight: { type: "int", label: "Stream height", default: 1080, min: 240, max: 4320, unit: "px", group: "Widget" },
});
\`\`\`

3. A widget in the video is one overlay, placed and framed with \`std/draw\`. An overlay is drawn in pixels of the
   stream and positioned by a fraction of the picture, which is why the size of the stream is an input:

\`\`\`js
import { corner, frame, COLORS } from "std/draw";
const [panel, addErr] = overlay.add(...corner(settings, W, H), W, H);
overlay.clear(panel);
frame(panel, W, H); // the dark panel, its outline and the accent bar
\`\`\`

4. The look of a widget: background \`#0c0c0ce6\`, a 2 pixel outline \`#3a3a3c\`, a 4 pixel accent bar \`#ffcc33\` on
   the left edge, text \`#ffffff\`, secondary text \`#a1a1a8\`, small labels in capitals (size 14 to 20), the main
   value large (52 to 72). Leave 24 pixels of padding and room between lines: text of size n needs about 1.3 n of height.
5. The overlay package draws only text, rectangles and lines. Text is one line, left aligned, and its width cannot
   be measured, so lay out with fixed positions. \`std/draw\` has \`disc\` for a circle and \`tag\` for a label.
   Redraw with \`overlay.clear\`, the shapes, then \`overlay.show\`. At most 500 shapes and 8 overlays per script.
6. Ask other hosts sparingly (every few minutes, not every second), keep the last good picture when a request
   fails, and try again later.
7. A state for the camera's rules (day or night, online or offline) is an event declared with \`stateless\` false:
   topic1 is the name of the service and one boolean \`active\` is the value, for example Daybreak with
   \`active\` true while it is day. Send it only when it changes. The camera's rule editor then offers it as a condition.
8. A service about what the camera sees (counting, lines, zones, speed) reads the objects with \`watch\` from
   \`std/scene\`: each track is a point with the place it had one picture earlier (\`track.previous\`) and a
   \`track.data\` object for the script's own notes. The lines and areas are inputs of type \`line\` and \`area\`,
   tested with \`crossing\` and \`speed\` of \`std/scene\` or \`inside\` of \`std/geometry\`, and drawn with \`canvas\`, \`path\`, \`boxes\` and \`card\` from
   \`std/draw\`. All of them use fractions of the picture, [0, 0] at the top left. The third model shows it.
9. No secrets in the file: a key or a password is an input of type \`password\`, which is saved on the camera
   and not in the script.

Three complete services follow at the end as models.
`;

export function instructions(): string {
	const wit = readdirSync(join(root, 'wit/deps')).sort().map((pkg) => `### ${pkg}\n\n\`\`\`wit\n${read(`wit/deps/${pkg}/${pkg}.wit`)}\n\`\`\``);
	const libs = readdirSync(join(root, 'stdlib')).filter((f) => f.endsWith('.js')).sort().map((f) => `### std/${f.replace(/\.js$/, '')}\n\n\`\`\`js\n${library(f)}\n\`\`\``);
	const models = ['examples/overlay/weather-widget.js', 'examples/event/daybreak.js', 'examples/std-scene/speed-between-lines.js'].map((path) => `### ${path.split('/').pop()}\n\n\`\`\`js\n${read(path)}\n\`\`\``);
	return [GUIDE, '## Package reference', ...wit, '## Library reference', ...libs, '## Model services', ...models].join('\n\n') + '\n';
}

// The same text as a skill for Claude: a SKILL.md to put into a folder named micro-services.
export function skill(): string {
	return `---
name: micro-services
description: Write a service (a JavaScript file) for the Micro Services app on Axis cameras. Use when asked to write, change or debug a script for Micro Services, an overlay widget for an Axis camera, the inputs of a script (std/inputs), counting or timing objects that cross lines or areas, or anything that names the packages param, vapix, overlay, event, datahub, vdo, kv, storage, files or http of that app.
---

${instructions()}`;
}

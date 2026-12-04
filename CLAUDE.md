# Micro Services ACAP

One ACAP (app id `microservices`, shown as "Micro Services") on an Axis camera: a page with a code editor where
you type JavaScript, press Run, and the script runs on the camera in a sandbox and talks to the device
through our own binding packages. The UI design draft is `ui_html/editor.html`.

Sibling project with the same owner and proven ACAP knowledge: `G:\cameravms` (NAVE). Its CLAUDE.md
holds platform rules that also apply here (reverse proxy, PreventDoSAttack, deploys).

## Rules

- **No em dashes, anywhere**: UI texts, docs, WIT comments, code comments, the spec. Use a colon, a
  comma or two sentences. (Owner's rule, Dec 1, 2026.)
- **Go-style errors in scripts**: a binding call that can fail never throws. Has a value: returns
  `[value, err]`. Has no value: returns `err`. Cannot fail: returns the value. `err` is `null` or
  `{ code, message }`. A wrong argument type is a script bug and throws a TypeError.
- **No native Axis library is linked.** Every binding package opens its library at start with dlopen
  (`crate::glib::open`, `crate::glib::symbol`). A device without the library still runs the host,
  only without that package. `scripts/build.sh` fails the build if the binary needs anything but the
  C library's own parts (libc, libm, libdl, libpthread, librt, libgcc_s).
- **No third-party ACAP wrappers.** Bindings are our own, written against the SDK headers (read them in
  the build image: `/opt/axis/acapsdk/sysroots/aarch64/usr/include`).
- **The WIT file is the single source of truth** of a package. Completion, hover, the docs panel and the
  Rust traits are generated from it. The build fails on an incomplete doc comment.
- Short package names, as the script global: `param`, `log` (not `axparameter`).
- A byte body is `list<u8>` in WIT and a `Uint8Array` in a script (helpers `bytes` / `take_bytes` in the
  engine's `packages/mod.rs`, `lib.bytes` in glue.js), 4 MB at most.
- A library that needs no new host access is JavaScript in `stdlib/<name>.js`, imported as
  `"std/<name>"`: precise JSDoc is its typing (the editor checks scripts against it), Go-style results.
- Commit only when the owner asks. Never commit `camera.env`.
- The Bash tool mangles heredocs that contain quotes. Write files with the Write tool; put larger
  patch scripts in a file and run it with `python -I`.

## Layout

```
wit/world.wit                    the engine world: imports every package, exports run(source, packages)
wit/deps/<pkg>/<pkg>.wit         one binding package: interface + doc comments (source of truth)
crates/engine/                   the script engine: QuickJS (rquickjs) as a WASM component (wasm32-wasip2)
  src/lib.rs                     run(): fresh QuickJS per run, script = ES module, timers, error positions
  src/glue.js                    log, console, and the Go-style helpers in __lib
  src/packages/<pkg>.rs + .js    script side of a package: native functions on __host, global object
stdlib/<name>.js                 libraries shipped in the app; scripts import them as "std/<name>"
examples/<pkg>/<name>.js         example scripts shipped in the app ("basics" needs no package)
services/<name>/                 the online service library: service.json (name, description, script, packages,
                                 network) and screenshot.jpg; the website's Services page is built from it
tests/<pkg>.js                   one test script per package, run with scripts/camrun.mjs
crates/host/                     the ACAP binary (aarch64), Rust + wasmtime (runtime only, no compiler)
  src/main.rs                    arguments, routes, info
  src/http.rs                    tiny HTTP/1.1 server (one request per connection, SSE)
  src/files.rs                   the user's files on the camera (list, read, write, rename, delete)
  src/background.rs              background scripts: the list, autostart, restart after a failure
  src/run.rs                     a run: Store per run, limits, Stop, events; `State` = what a run can reach
  src/bindings.rs                wasmtime bindgen of wit/ (one Host trait per interface)
  src/glib.rs                    shared GLib: dlopen helpers, GError, g_free, the main loop thread
  src/packages/mod.rs            the registry: Packages (one Option field per package), load(), Info
  src/packages/<pkg>.rs          native side of a package: open(dev) + `impl <wit>::Host for State`
crates/tools/                    build-time only: `gen` (WIT -> d.ts, docs.json), `precompile`, `imports`
ui/                              the editor page: plain JS + Monaco (bundled), Vite. No framework.
app/                             ACAP folder: manifest.json, LICENSE, html/redirect.html
scripts/                         build.sh (in the container), docker-build.sh, uicheck.mjs, probe.mjs,
                                 camrun.mjs, camera-lock.sh
build/                           output: gen/ (generated files, engine.wasm, engine.cwasm), *.eap
```

## How a run works

Editor -> `POST api/run?file=<path>` (a saved file; the user's files live in `localdata/files` on the
camera, `build/dev-files` on a PC, see `files.rs`) -> host starts a thread: new wasmtime Store (32 MB memory
limit, epoch ticks every 10 ms that check Stop) -> instantiates the precompiled engine component ->
`run(entry, files, packages)` -> QuickJS evaluates the entry file as an ES module; the host hands over
every script file, so imports work without the engine having file access. A run has no time limit:
it ends with the script (and its timers), with Stop, or about 15 s after nobody reads its output. Package
functions are WIT imports implemented by the host on `State`. Output goes to the run's event list and
to the editor as Server-Sent Events (`GET api/runs/{id}/events`).

The engine imports only our packages plus a clock and random numbers; every other WASI import traps.
A script cannot be interrupted while it is inside a host call, so a package function that waits must
wait in short steps (100 ms or less) and return when `state.cancelled()` turns true.

## Adding a binding package

Say the package is `foo` (global object `foo` in scripts).

1. `wit/deps/foo/foo.wit`: `package host:foo@0.1.0;` with one interface. Every function needs a
   one-line summary, `@param` for each parameter, `@error` if it returns `result<_, error>`, and
   exactly one `@example` in the Go style. Use the same `record error { code: u32, message: string }`
   as `param`. `@variadic` turns a trailing `list<string>` into separate arguments.
2. `wit/world.wit`: one `import host:foo/<interface>@0.1.0;` line.
3. `crates/host/src/packages/foo.rs`: `pub type Handle`, `pub fn open(dev: bool) -> Result<Handle, String>`
   (dlopen the library and look up every function; the error text names what is missing; with `dev`
   return a stand-in so the editor can be worked on at a PC), and `impl <wit>::Host for State`.
   Copy every string, list and error the library returns into Rust and free it, so no native memory
   outlives a call. Model: `packages/param.rs`.
4. `crates/host/src/packages/mod.rs`: `pub mod foo;`, a field in `Packages`, a block in `load()`.
5. `crates/engine/src/packages/foo.rs` and `foo.js`: native functions on `__host` (prefix their names
   with the package name, they share one object), and the global object built with `lib.pair` /
   `lib.only`. Model: `param.rs`, `param.js`. Register it in `crates/engine/src/packages/mod.rs`
   (`mod foo;` and an entry in `ALL`).
6. `app/manifest.json`: whatever the library needs (D-Bus methods, groups, ...), nothing more.
7. A test script `tests/foo.js` that exercises every function and logs the results, and at least one
   short example in `examples/foo/` (shown in the editor's file panel when the device has the package).
8. If a run must release something when it ends (subscriptions, overlays), keep it in a field of
   `State` (run.rs) whose Drop releases it. The state is dropped before the "end" event is sent.

The editor needs no change: completion, hover and the docs panel pick the package up from the
generated files, and only when the device has it.

Libraries built on GLib that deliver callbacks need the main loop: call `crate::glib::main_loop()` in
`open()`. Callbacks arrive on that thread; hand their data to the run through thread-safe queues.

## Build, run, test

- `.\build.ps1` builds everything into `build\*.eap` (Node for the editor, Docker for the rest; the
  sources are copied into a build container, no folder is shared). `.\build.ps1 -Engine` builds only
  the engine and the generated files into `build\gen`, which the host on a PC needs.
  From bash: `bash scripts/docker-build.sh [engine]`. `BUILDER=<name>` gives a separate container and
  cache, so several copies of the project can build at once.
- `.\deploy.ps1` installs on the camera of `camera.env` (ip, username, password) and starts the app.
  One camera: take the lock first when others may be testing, `bash scripts/camera-lock.sh acquire <who>`,
  and release it after install + test.
- `node scripts/camrun.mjs <file.js>` runs a script on the camera and prints its output;
  `--info` prints the packages and whether they are available; `--local` talks to a host on this PC
  (`--port=<n>` for another port); `--keep` leaves the file on the camera.
- Host on a PC with stand-in packages: `cargo run --release -p host -- --dev` (needs `build\gen`).
- Editor with hot reload at http://localhost:5174/ (in `ui/`): `npm run dev` uses the host on this PC,
  `npm run dev:camera` uses the app on the camera, so UI changes need no redeploy.
- `node scripts/uicheck.mjs <url>` checks the page in headless Edge (completion, the null check of the
  pair, runs, Stop, docs). `node scripts/probe.mjs <url> <snippet.js>` evaluates a snippet in the page.
- Dev camera: 10.0.0.48 (P3265-V, AXIS OS 12). App: `https://10.0.0.48/local/microservices/ui/`, log:
  `/axis-cgi/admin/systemlog.cgi?appname=microservices`. The camera has PreventDoSAttack on: about 5 requests
  to the same URL in 30 s block the client for minutes, so repeated calls carry a changing query.

## Things that already cost time

- The camera forbids inline scripts (Content-Security-Policy `script-src 'self'`): no `<script>` with
  code in `ui/index.html`.
- wasmtime: `max_wasm_stack` must stay below the async stack size (2 MB); the precompiled engine only
  loads with the same wasmtime version and settings (`engine_config.rs` is shared with the precompiler).
- Cargo sets `LD_LIBRARY_PATH`, and the SDK's environment script refuses to run with it. The linker
  wrapper in the image therefore has the compiler line baked in.
- Monaco fixes a hover's height before it adds the "View Problem" row; `style.css` sets the hover to
  `height: auto`.
- An interrupted upload removes the app from the camera. Let `deploy.ps1` finish.
- Memory: 32 MB per run and 64 MB for all runs together (`MEMORY_POOL` in run.rs), so the host stays
  under the owner's 100 MB. The pool counts real growth: a small script holds 1.6 MB of it and adds
  0.5 to 2 MB to the host, so ten background scripts (`MAX` in background.rs) and an editor run fit
  (about 42 MB in all; `scriptMemoryBytes` in api/info is the pool in use). The camera runs
  JavaScript about 12 times slower than a PC: byte-by-byte work in a script is slow, built-ins
  (JSON, fill, indexOf) are fast.
- The editor's files are embedded gzip-compressed by build.rs and served with `Content-Encoding: gzip`;
  `assets/*` (hashed names) are cached by the browser, `index.html` never.
- The editor page: files on the left (only the user's files), a side column on the right with the live
  view over the docs (one width, dragged at its left edge), examples in a dialog (`Examples` button).
  The docs of the `std/` libraries are read in the page from their source (`ui/src/libdocs.js`): the
  comment at the top of the file and the JSDoc before each export, so keep those complete.
- The live view (`ui/src/live.js`, media-stream-library 13) plays `wss://<camera>/rtsp-over-websocket`
  with the browser's own login, at the stream's default resolution, because an overlay is drawn in
  stream pixels and is cut off on a smaller stream. It stops while the page is hidden. Retries grow
  to 30 s (PreventDoSAttack). `npm run dev:camera` proxies the socket; `npm run dev` has no picture.
- Headless Edge sometimes reports the page as hidden, which stops the live view: a failed live check
  in `uicheck.mjs` is worth one more run. The check starts and stops runs, so do not run it against the
  camera while the owner works there.
- A service (a script meant to be shared) starts with one to three comment lines, then declares what a user
  may change with `inputs({ ... })` from `std/inputs` (position, stream size and so on, with labels, defaults
  and limits), and places its widget with `corner` and `frame` of `std/draw`. Models: `examples/overlay/weather-widget.js`,
  `examples/event/daybreak.js`, `examples/std-scene/speed-between-lines.js`. The same rules are in `website/src/lib/llm.ts`, which builds `llms.txt` and
  the Claude skill of the website from the WIT files, the `std/` libraries and those three scripts.
- A script that is killed from outside (a `timeout` around `camrun.mjs`, a background `&`) leaves its file and
  sometimes its run on the camera. Stop the run through `api/runs/<id>/stop` and delete the file.
- Inputs (`stdlib/inputs.js`, `ui/src/inputs.js`): the editor reads the fields from the text of the script
  (a small reader of plain values, no eval because of the CSP), so the object inside `inputs( ... )` must be
  literal. The same `check` of the library runs in the panel and in the script. The values are saved by the host
  per file (`localdata/inputs.json`, `api/inputs/<file>`), only those that differ from the default, and the host
  puts them into the copy of `std/inputs.js` it hands to a run (the marker `/*@saved*/ null`).
- Lines and areas are inputs of type `line` and `area`: lists of [x, y] in fractions of the picture, drawn and
  dragged on the live view (`ui/src/shapes.js`, an SVG layer fitted to the picture inside the pane) while the
  Inputs panel is open. `std/geometry` (crossed, inside), `std/scene` (the camera's scene description as tracks, crossing, speed,
  with a register of 64) and `std/draw` (corner, frame, card, disc, tag, canvas, box, boxes, path) work on the same fractions.
- Scene metadata: `std/scene` reads `mdb.com.axis.analytics_scene_description.v0.beta` from the data hub (JSON
  wrapped as base64 in `data`). With nothing in view the camera sends an empty frame about every 2 s. With an object it sends ten frames a second:
  `observations` with `bounding_box` (left, top, right, bottom as fractions), `track_id` (a UUID), `timestamp`,
  and `class` only once the object is classified, so `kind` is empty until then (checked on the P3265-V).
  Tests feed made-up frames with `describe` to `acap.microservices.topic8`.
- The agent (`ui/src/agent.js`, `crates/host/src/agent.rs`): a chat panel where an AI model writes the script
  into the editor. The camera's page policy is `connect-src 'self'`, so every request goes through the host
  (`POST api/agent/chat`), which adds the provider's address and key and streams the answer back. The key is
  kept in `localdata/agent.json` and never given out (`GET api/agent` only says `hasKey`). The loop, the tools
  (list, read, write, edit, run) and the three request formats (Claude, OpenAI and compatible, Gemini) live in
  the page. A model's turn is kept in the provider's own form too and sent back unchanged (thinking blocks,
  signatures). Its instructions are `docs/guide.md` (shared with `llm.ts`), the generated `bindings.d.ts`, the
  libraries and the three model services. A run asked for by the agent needs the user's click.
  Tested with made-up streams and a mock OpenAI-compatible server, not yet with real keys.
- Logins of the http package (`auth` in `http.request`) are answered in `packages/http.rs`, not by curl: basic,
  and digest with MD5 (written out there) or SHA-256. What a server asked for is kept per run (`State.http_logins`),
  so only the first call takes two requests. `device()` of `std/vapix` builds on it: the library's functions send
  through a module variable (`target`), which a function of a device switches for the length of its call.
  `std/aoa` reads AXIS Object Analytics (`/local/objectanalytics/control.cgi`, API 1.2). The test server
  (`tests/http-server.mjs`) asks for logins and plays an Axis I/O module; no real second Axis device was tested.
- `std/overlays` is the camera's own overlay API (dynamicoverlay.cgi, the picture store, dynamic texts
  #D1 to #D16, overlaymodifiers.cgi, privacymask.cgi), not the `overlay` package. Its API error codes
  (100 to 321) get 1000 added, so they do not read as HTTP statuses. A picture upload is a multipart
  body of bytes: `vapix.postBytes`. What it makes stays on the camera after the script ends, so
  `tests/std-overlays.js` removes everything it adds. Mask corners are fractions, sent as pixels of the
  largest resolution (`Properties.Image.Resolution`).
- `events()` of `std/vapix` reads GetEventInstances (`/vapix/services`, SOAP) and gives each event's keys
  and a ready filter. It exists because a filter with a key the event lacks never matches and gives no
  error (an agent copied `active` from the virtual input example onto an Object Analytics event).
- The agent's `fetch_url` tool reads a web page through the host (`POST api/agent/fetch`, a GET with the
  rules of the http package); the page turns the HTML into text (`pageText`) and hands it out in parts.
- Scripts are ES modules: top-level `return` is a syntax error. Tests and examples use if/else or a function.
- `npm run dev:camera`: the Vite proxy keeps a run's stream open after the browser is gone, so a script
  left running there is not stopped by the host. Press Stop. On the camera itself it is stopped.
- `resources` in the manifest is a top-level key beside `acapPackageConf`; acap-build rejects it inside.
- The engine's own Rust code needs `wasi:random/insecure-seed` (hash maps); run.rs provides it.

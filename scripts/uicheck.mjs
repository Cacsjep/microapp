// Checks the editor page in headless Edge over the DevTools protocol: completion, the null check of
// the Go-style pair, imports between files, a run, Stop, the files and docs panels.
// Works against the Vite dev server and against a camera.
//   node scripts/uicheck.mjs http://localhost:5174/ [screenshot.png]
//   node scripts/uicheck.mjs https://<camera>/local/microservices/ui/ shot.png     (reads camera.env for the login)
// It works in two files of its own (uicheck.js, uicheck-util.js) and removes them at the end.
// Clicks are real mouse events, not element.click() (see NAVE's notes).
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const url = process.argv[2] || 'http://localhost:5174/'
const shot = process.argv[3]
const port = 9335
let login = null
if (url.startsWith('https://')) {
  // camera.env of the project, wherever the script is started from.
  const path = join(dirname(fileURLToPath(import.meta.url)), '..', 'camera.env')
  const env = {}
  if (existsSync(path)) {
    for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
      const m = /^\s*([A-Za-z_]+)\s*[:=]\s*(.*)$/.exec(line)
      if (m) env[m[1].toLowerCase()] = m[2].trim()
    }
  }
  login = { username: env.username || env.camera_user, password: env.password || env.camera_pass }
}
const edge = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(existsSync)
const child = spawn(edge, ['--headless=new', '--ignore-certificate-errors', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-features=CalculateNativeWinOcclusion', '--no-first-run', '--no-default-browser-check', `--remote-debugging-port=${port}`, '--remote-allow-origins=*', '--window-size=1500,900', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'uicheck-'))}`, 'about:blank'], { stdio: 'ignore' })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let failed = 0
let tidy = null // removes the check's files from the camera; set while they exist
const check = (name, ok, detail) => { if (!ok) failed++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail !== undefined ? '  ' + detail : '')) }
const STARTER = 'const [model, err] = param.get("root.Brand.ProdShortName");\nif (err) {\n  log.error(err.message);\n} else {\n  log.info("This camera is a " + model);\n}\n'

try {
  let target
  for (let i = 0; i < 50 && !target; i++) {
    await sleep(200)
    target = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).then((l) => l.find((t) => t.type === 'page')).catch(() => null)
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((r) => (ws.onopen = r))
  let seq = 0
  const waiting = new Map()
  const problems = []
  const outside = [] // requests to any other host than the page's own
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data)
    if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); return }
    if (m.method === 'Fetch.authRequired') send('Fetch.continueWithAuth', { requestId: m.params.requestId, authChallengeResponse: login ? { response: 'ProvideCredentials', ...login } : { response: 'CancelAuth' } })
    if (m.method === 'Fetch.requestPaused') send('Fetch.continueRequest', { requestId: m.params.requestId })
    if (m.method === 'Network.requestWillBeSent' && /^https?:/.test(m.params.request.url) && new URL(m.params.request.url).host !== new URL(url).host) outside.push(m.params.request.url)
    if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text)
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') problems.push(m.params.entry.text + ' ' + (m.params.entry.url || ''))
  }
  const send = (method, params = {}) => new Promise((resolve) => { const id = ++seq; waiting.set(id, resolve); ws.send(JSON.stringify({ id, method, params })) })
  const js = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || 'evaluate failed')
    return r.result.result.value
  }
  const until = async (expression, ms = 20000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) if (await js(expression)) return true; return false }
  const click = async (selector) => {
    const p = await js(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 })
  }
  // The model of the open file.
  const M = 'monaco.editor.getEditors()[0].getModel()'
  const put = (name, text) => js(`fetch('../api/files/${name}?n=' + Date.now(), { method: 'PUT', body: ${JSON.stringify(text)} }).then((r) => r.status)`)
  const remove = (name) => js(`fetch('../api/files/${name}?n=' + Date.now(), { method: 'DELETE' }).then((r) => r.status)`)
  const setCode = (code) => js(`${M}.setValue(${JSON.stringify(code)})`)
  const markers = () => js(`monaco.editor.getModelMarkers({ resource: ${M}.uri }).map((m) => m.startLineNumber + ': ' + m.message)`)
  const complete = (code) => js(`(async () => { const m = ${M}; m.setValue(${JSON.stringify(code)}); const w = await (await monaco.languages.typescript.getJavaScriptWorker())(m.uri); const c = await w.getCompletionsAtPosition(m.uri.toString(), m.getValue().length); return c ? c.entries.map((e) => e.name) : [] })()`)
  const runAndWait = async (code) => {
    await setCode(code)
    await js(`document.querySelector('#clearBtn').click()`)
    await click('#runBtn')
    await until(`!!document.querySelector('.ln')`, 5000)
    await until(`!document.querySelector('.ln.busy')`, 15000)
    return js(`[...document.querySelectorAll('.ln')].slice(-6).map((l) => l.className.replace('ln ', '') + ' | ' + l.innerText.replace(/\\s+/g, ' ').trim())`)
  }

  await send('Page.enable'); await send('Runtime.enable'); await send('Log.enable'); await send('Network.enable')
  await send('Fetch.enable', { handleAuthRequests: true })
  const t0 = Date.now()
  await send('Page.navigate', { url })
  check('editor loads', await until('window.__ready === true'), (Date.now() - t0) + ' ms')
  // The checks work in files of their own, so the user's files stay as they are.
  tidy = async () => { await remove('uicheck.js').catch(() => {}); await remove('uicheck-util.js').catch(() => {}) }
  await put('uicheck.js', STARTER)
  await put('uicheck-util.js', 'export const twice = (x) => x * 2;\n')
  await js(`localStorage.setItem('microservices.file', 'uicheck.js'); location.reload()`)
  await sleep(500)
  check('reload opens the file that was open', (await until('window.__ready === true')) && (await js(`${M}.uri.path`)) === '/uicheck.js')
  const panel = await js(`document.querySelector('#filesMain').innerText.replace(/\\s+/g, ' ')`)
  check('files panel lists the files, and only those', /uicheck\.js/.test(panel) && !/Examples|Libraries/.test(panel), panel.slice(0, 200))
  await sleep(2500)
  check('starter script has no underlines', (await markers()).length === 0, JSON.stringify(await markers()))

  const names = await complete('param.')
  check('param. offers get and set', ['get', 'set'].every((n) => names.includes(n)), names.join(' '))
  const globals = await complete('')
  check('no browser objects offered', !globals.includes('window') && !globals.includes('fetch') && !globals.includes('document'), `${globals.length} globals, log:${globals.includes('log')} sleep:${globals.includes('sleep')}`)

  await setCode('const [model, err] = param.get("root.Brand.ProdShortName");\nlog.info(model.length);\nparam.nope();\n')
  await sleep(2500)
  let m = await markers()
  check('value used before err is checked is underlined', m.some((x) => x.startsWith('2:') && /null/.test(x)), JSON.stringify(m))
  check('unknown function is underlined', m.some((x) => x.startsWith('3:')))
  await setCode('import { twice } from "./uicheck-util.js";\nconst [model, err] = param.get("root.Brand.ProdShortName");\nif (!err) log.info(model.length, twice(2));\nawait Promise.resolve();\n')
  await sleep(2500)
  m = await markers()
  check('after the err check the value is usable; import and top-level await are accepted', m.length === 0, JSON.stringify(m))
  await setCode('import { nope } from "./uicheck-util.js";\n')
  await sleep(2500)
  check('an import of a name the other file does not export is underlined', (await markers()).some((x) => x.startsWith('1:')), JSON.stringify(await markers()))

  let out = await runAndWait(STARTER)
  check('starter script runs', out.some((l) => /^info \|.*This camera is a /.test(l)) && !out.some((l) => /^end (bad|cut)/.test(l)), JSON.stringify(out))
  // Time from Run to the first output line, measured in the page (the save before the run is part of it).
  await js(`document.querySelector('#clearBtn').click()`)
  const first = await js(`new Promise((resolve) => { const lines = document.querySelector('#lines'); const t = performance.now(); const o = new MutationObserver(() => { if (lines.querySelector('.ln.info')) { o.disconnect(); resolve(Math.round(performance.now() - t)) } }); o.observe(lines, { childList: true }); document.querySelector('#runBtn').click() })`)
  await until(`!document.querySelector('.ln.busy')`, 15000)
  console.log('INFO time from Run to first output: ' + first + ' ms')
  out = await runAndWait('import { twice } from "./uicheck-util.js";\nlog.info("twice", twice(21));\nsetTimeout(() => log.info("later"), 200);\n')
  check('a script imports another file, and timers run', out.some((l) => /twice 42/.test(l)) && out.some((l) => /later/.test(l)), JSON.stringify(out))
  out = await runAndWait('const [v, err] = param.get("DoesNotExist");\nlog.warn(v, err);\nconsole.log("still running");\n')
  check('a failed call returns [null, err] and the script goes on', out.some((l) => /^warn \|.*null \{"code"/.test(l)) && out.some((l) => /still running/.test(l)), JSON.stringify(out))
  out = await runAndWait('log.info("a");\nthrow new Error("boom");\n')
  check('uncaught error shows its line', /Error: boom.*line 2/.test(out.at(-1)), out.at(-1))

  await setCode('log.info("looping");\nwhile (true) {}\n')
  await js(`document.querySelector('#clearBtn').click()`)
  await click('#runBtn')
  const live = await until(`!!document.querySelector('.ln.busy') && /looping/.test(document.querySelector('#lines').innerText)`, 8000)
  check('output arrives while the script still runs', live)
  await sleep(600) // the page ignores a Stop in the first moment after Run, so a double-click cannot start and stop
  await click('#runBtn')
  await until(`!document.querySelector('.ln.busy')`, 8000)
  check('Stop ends an endless loop', /Stopped by the user/.test(await js(`([...document.querySelectorAll('.ln.end')].at(-1) || {}).innerText || ''`)))

  // F1 on a function opens the docs at that function; the hover offers the same as a link.
  await setCode(STARTER)
  await js(`(() => { const e = monaco.editor.getEditors()[0]; e.setPosition({ lineNumber: 1, column: 31 }); e.focus() })()`)
  for (const type of ['rawKeyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'F1', code: 'F1', windowsVirtualKeyCode: 112, nativeVirtualKeyCode: 112 })
  await until(`!document.querySelector('#docs').hidden`, 3000)
  const page = await js(`document.querySelector('#docsMain').innerText.replace(/\\s+/g, ' ').slice(0, 60)`)
  check('F1 on param.get opens its docs', /param\.get/.test(page) && /Reads a parameter/.test(page), page)
  await js(`monaco.editor.getEditors()[0].trigger('check', 'editor.action.showHover', {})`)
  await until(`!!document.querySelector('.monaco-hover') && /Open docs/.test(document.querySelector('.monaco-hover').innerText) && /Reads a parameter/.test(document.querySelector('.monaco-hover').innerText)`, 6000)
  const hover = await js(`(document.querySelector('.monaco-hover') || {}).innerText || ''`)
  check('hover shows the summary and an Open docs link', /Reads a parameter/.test(hover) && /Open docs/.test(hover), hover.replace(/\s+/g, ' ').slice(0, 120))
  await js(`document.querySelector('#docsClose').click()`)
  await click('#docsBtn')
  await until(`!document.querySelector('#docs').hidden`, 3000)
  const docs = await js(`document.querySelector('#docsMain').innerText.replace(/\\s+/g, ' ').slice(0, 160)`)
  check('docs panel lists the functions', /get\(name\)/.test(docs) && /set\(name, value\)/.test(docs), docs)
  // The shipped libraries are part of the docs, read from their own source.
  const libs = await js(`[...document.querySelectorAll('#docsMain [data-fn]')].map((b) => b.dataset.fn).filter((id) => id.includes('#'))`)
  check('docs panel lists the library functions', ['std/vapix#deviceInfo', 'std/vapix#ptz.position', 'std/test#assert.equal', 'std/time#every'].every((id) => libs.includes(id)), libs.length + ' functions')
  await js(`document.querySelector('#docsMain [data-fn="std/vapix#deviceInfo"]').click()`)
  const libPage = await js(`document.querySelector('#docsMain').innerText.replace(/\\s+/g, ' ')`)
  check('a library function has its page with the import', /from "std\/vapix"/.test(libPage) && /import \{ deviceInfo \} from "std\/vapix";/.test(libPage), libPage.slice(0, 120))
  // Examples have their own dialog.
  await click('#examplesBtn')
  await until(`document.querySelector('#examples').open`, 3000)
  const examples = await js(`document.querySelector('#examplesMain').innerText.replace(/\\s+/g, ' ')`)
  check('the examples dialog lists the examples with what they do', /Read a parameter/i.test(examples) && /Hello/.test(examples) && /smallest script/.test(examples), examples.slice(0, 120))
  await js(`document.querySelector('#examplesClose').click()`)
  // The live view: its pane opens over the docs. On a camera the picture must play.
  await click('#liveBtn')
  await until(`!document.querySelector('#live').hidden`, 3000)
  if (url.startsWith('https://') || process.env.LIVE) {
    const plays = await until(`document.querySelector('#liveVideo').videoWidth > 0 && document.querySelector('#liveVideo').currentTime > 0.5 && document.querySelector('#liveState').hidden`, 20000)
    check('the live view plays the camera\'s picture', plays, await js(`document.querySelector('#liveVideo').videoWidth + ' x ' + document.querySelector('#liveVideo').videoHeight + ' ' + document.querySelector('#liveState').innerText`))
  } else check('the live view opens', !(await js(`document.querySelector('#live').hidden`)))
  if (!shot) await click('#liveBtn')
  if (shot) {
    await runAndWait(STARTER)
    await sleep(500)
    const png = await send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(shot, Buffer.from(png.result.data, 'base64'))
    console.log('screenshot: ' + shot)
  }
  await js(`localStorage.removeItem('microservices.file')`)
  await sleep(1800) // let the last change be saved before the files go
  tidy = null
  await remove('uicheck.js')
  await remove('uicheck-util.js')
  check('the page asks no other host for anything', outside.length === 0, outside.slice(0, 3).join(' '))
  check('no page errors', problems.length === 0, problems.slice(0, 5).join(' | '))
  ws.close()
} catch (e) {
  failed++
  console.log('FAIL the check itself broke: ' + e.message)
} finally {
  // The check's own files go from the camera also when it broke half way.
  if (tidy) await tidy().catch(() => {})
  child.kill()
}
console.log(failed ? `${failed} check(s) failed` : 'all checks passed')
process.exit(failed ? 1 : 0)

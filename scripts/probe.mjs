// Runs a snippet in the editor page in headless Edge and prints what it returns. For looking at
// layout questions without clicking around:  node scripts/probe.mjs <url> <file.js> [screenshot.png]
// The snippet is the body of an async function; `sleep(ms)` is available.
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const [url, file, shot] = process.argv.slice(2)
const port = 9336
const edge = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(existsSync)
const child = spawn(edge, ['--headless=new', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-features=CalculateNativeWinOcclusion', '--no-first-run', '--no-default-browser-check', '--ignore-certificate-errors', `--remote-debugging-port=${port}`, '--remote-allow-origins=*', '--window-size=' + (process.env.SIZE || '1400,900'), `--user-data-dir=${mkdtempSync(join(tmpdir(), 'probe-'))}`, 'about:blank'], { stdio: 'ignore' })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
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
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id) } }
  const send = (method, params = {}) => new Promise((resolve) => { const id = ++seq; waiting.set(id, resolve); ws.send(JSON.stringify({ id, method, params })) })
  const js = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || 'evaluate failed')
    return r.result.result.value
  }
  await send('Page.enable'); await send('Runtime.enable')
  await send('Page.navigate', { url })
  for (let i = 0; i < 100 && !(await js('window.__ready === true')); i++) await sleep(200)
  const out = await js(`(async () => { const sleep = (ms) => new Promise((r) => setTimeout(r, ms)); ${readFileSync(file, 'utf8')} })()`)
  console.log(typeof out === 'string' ? out : JSON.stringify(out, null, 1))
  if (shot) writeFileSync(shot, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'))
  ws.close()
} finally {
  child.kill()
}

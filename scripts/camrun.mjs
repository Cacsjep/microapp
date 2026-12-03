// Runs a script on the camera from the command line and prints its output, like the editor does.
//   node scripts/camrun.mjs test.js            save the file on the camera of camera.env and run it there
//   node scripts/camrun.mjs --keep test.js     the same, and leave the file on the camera
//   node scripts/camrun.mjs --info             print /api/info (packages and whether they are available)
//   node scripts/camrun.mjs --local test.js    use a host on this PC instead (cargo run -p host -- --dev)
//   node scripts/camrun.mjs --port=2731 test.js   the same, for a host started with --addr 127.0.0.1:2731
// Exit code 0 when the run finished, 1 otherwise.
import { readFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0' // the camera's certificate is self-signed
const args = process.argv.slice(2)
const port = (args.find((a) => a.startsWith('--port=')) || '').slice(7)
const local = args.includes('--local') || !!port
const info = args.includes('--info')
const file = args.find((a) => !a.startsWith('--'))

let base = 'http://127.0.0.1:' + (port || 2719)
const headers = {}
if (!local) {
  // camera.env of this copy, or of the main project folder.
  const here = join(dirname(fileURLToPath(import.meta.url)), '..', 'camera.env')
  const path = [here, 'G:/microapp/camera.env'].find(existsSync)
  if (!path) throw new Error('camera.env is missing (ip, username, password)')
  const env = {}
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_]+)\s*[:=]\s*(.*)$/.exec(line)
    if (m) env[m[1].toLowerCase()] = m[2].trim()
  }
  base = 'https://' + env.ip + '/local/microservices'
  headers.Authorization = 'Basic ' + Buffer.from(env.username + ':' + env.password).toString('base64')
  headers.Origin = 'https://' + env.ip
}
// A changing query: AXIS OS blocks a client that repeats one URL too often (PreventDoSAttack).
const fresh = (path) => base + path + '?n=' + Date.now().toString(36)

if (info) {
  console.log(JSON.stringify(await (await fetch(fresh('/api/info'), { headers })).json(), null, 1))
  process.exit(0)
}
if (!file) {
  console.error('usage: node scripts/camrun.mjs [--local] <script.js> | --info')
  process.exit(2)
}
// A run starts from a saved file. The script is saved under its own name, unless you have a file of
// that name on the camera already: then it gets a name of its own, so your file is not replaced.
const base_name = file.replaceAll('\\', '/').split('/').pop()
const listed = (await (await fetch(fresh('/api/files'), { headers })).json()).files
const name = listed.some((f) => f.path === base_name) && !args.includes('--keep') ? 'camrun-' + process.pid + '-' + base_name : base_name
const at = (path) => base + path + '?n=' + Date.now().toString(36)
let result = ''
let saved = false
try {
  const save = await fetch(at('/api/files/' + encodeURIComponent(name)), { method: 'PUT', headers, body: readFileSync(file) })
  if (!save.ok) throw new Error('saving ' + name + ' failed: ' + save.status + ' ' + (await save.text()))
  saved = true
  const start = await fetch(at('/api/run') + '&file=' + encodeURIComponent(name), { method: 'POST', headers })
  if (!start.ok) throw new Error('start failed: ' + start.status + ' ' + (await start.text()))
  const { id } = await start.json()
  const events = await fetch(at('/api/runs/' + id + '/events'), { headers })
  const decoder = new TextDecoder()
  let buffer = ''
  for await (const chunk of events.body) {
    buffer += decoder.decode(chunk, { stream: true })
    let end
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, end)
      buffer = buffer.slice(end + 2)
      if (!block.startsWith('data: ')) continue
      const m = JSON.parse(block.slice(6))
      if (m.type === 'log') console.log(m.level.padEnd(5) + ' ' + m.text)
      else if (m.type === 'skipped') console.log('NOTE  ' + m.count + ' older lines were dropped')
      else if (m.type === 'error') console.log('ERROR ' + m.message + (m.line ? ' (' + (m.file || '') + ' line ' + m.line + (m.column ? ', column ' + m.column : '') + ')' : ''))
      else if (m.type === 'end') { result = m.result; console.log('END   ' + m.result + ' after ' + m.ms + ' ms') }
    }
  }
} catch (e) {
  console.error(e.message)
} finally {
  // The file was only saved to run it: it goes again, also after a failure, unless --keep was given.
  if (saved && !args.includes('--keep')) await fetch(at('/api/files/' + encodeURIComponent(name)), { method: 'DELETE', headers }).catch(() => {})
}
process.exit(result === 'finished' ? 0 : 1)

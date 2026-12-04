// A tiny HTTP server for tests/http.js. It runs on this PC and the camera calls it.
//   node tests/http-server.mjs <address> [port] [key.pem cert.pem]
// It listens on <address>:<port> (default 28719) and on <port>+1 (a second origin, for the
// redirect that changes host). With a key and a certificate it also serves https on <port>+2
// (a self-signed certificate, for the certificate check). Stop it with Ctrl+C.
// It also asks for logins (/auth/...) and plays an Axis I/O module with two outputs and an Object
// Analytics scenario (/axis-cgi/..., /local/objectanalytics/..., user "root", password "pass"),
// for tests/http.js, tests/std-vapix-device.js and tests/std-aoa.js.
import http from 'node:http'
import https from 'node:https'
import { readFileSync } from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'

const address = process.argv[2]
const port = Number(process.argv[3] || 28719)
const [keyFile, certFile] = process.argv.slice(4)
if (!address) {
  console.error('usage: node tests/http-server.mjs <address> [port] [key.pem cert.pem]')
  process.exit(2)
}
const other = 'http://' + address + ':' + (port + 1)

// ---- Logins ----
const stats = { requests: 0, challenges: 0 }
const nonces = new Map() // nonce -> how often it was used
const hash = (algorithm, text) => createHash(algorithm.startsWith('SHA-256') ? 'sha256' : 'md5').update(text).digest('hex')
// Checks a digest login. Returns { user, nc } or the WWW-Authenticate value to answer 401 with.
// `uses` is how often a nonce is good; after that the answer says stale=true.
function digest(req, { user, password, algorithm = 'MD5', qop = true, named = true, uses = Infinity, realm = 'test realm' }) {
  const challenge = (stale) => {
    const nonce = randomBytes(12).toString('hex')
    nonces.set(nonce, 0)
    stats.challenges++
    return 'Digest realm="' + realm + '", nonce="' + nonce + '", opaque="op-' + algorithm + '"' + (named ? ', algorithm=' + algorithm : '') + (qop ? ', qop="auth"' : '') + (stale ? ', stale=true' : '')
  }
  const header = req.headers.authorization || ''
  if (!header.startsWith('Digest ')) return challenge(false)
  const given = {}
  for (const m of header.slice(7).matchAll(/(\w+)=(?:"((?:[^"\\]|\\.)*)"|([^,]*))/g)) given[m[1]] = m[2] !== undefined ? m[2].replace(/\\(.)/g, '$1') : m[3].trim()
  if (!nonces.has(given.nonce)) return challenge(false)
  let ha1 = hash(algorithm, user + ':' + realm + ':' + password)
  if (algorithm.endsWith('-sess')) ha1 = hash(algorithm, ha1 + ':' + given.nonce + ':' + given.cnonce)
  const ha2 = hash(algorithm, req.method + ':' + given.uri)
  const expected = qop ? hash(algorithm, [ha1, given.nonce, given.nc, given.cnonce, 'auth', ha2].join(':')) : hash(algorithm, [ha1, given.nonce, ha2].join(':'))
  const right = given.username === user && given.realm === realm && given.uri === req.url && given.response === expected && given.opaque === 'op-' + algorithm && (!qop || (given.qop === 'auth' && parseInt(given.nc, 16) === nonces.get(given.nonce) + 1))
  if (!right) return challenge(false)
  if (nonces.get(given.nonce) >= uses) return challenge(true)
  nonces.set(given.nonce, nonces.get(given.nonce) + 1)
  return { user, nc: given.nc || '' }
}

// ---- The stand-in Axis device ----
const device = {
  ports: [
    { port: '0', name: 'Output 1', usage: '', direction: 'output', state: 'open', normalState: 'open', configurable: false },
    { port: '1', name: 'Output 2', usage: '', direction: 'output', state: 'open', normalState: 'open', configurable: false },
    { port: '2', name: 'Input 1', usage: '', direction: 'input', state: 'open', normalState: 'open', configurable: false },
  ],
  occupancy: { human: 2, car: 1, total: 3 },
  // The second origin plays an older module: no port management API, only port.cgi (ports from 1).
  old: { 1: false, 2: false },
}
function axis(path, request) {
  const error = (code, message) => ({ apiVersion: '1.0', error: { code, message } })
  const data = (value) => ({ apiVersion: '1.0', method: request.method, data: value })
  if (path === '/axis-cgi/io/portmanagement.cgi') {
    if (request.method === 'getPorts') return data({ numberOfPorts: device.ports.length, items: device.ports })
    if (request.method === 'setPorts') {
      for (const wanted of request.params.ports) {
        const port = device.ports.find((p) => p.port === wanted.port)
        if (!port) return error(2104, 'Invalid port')
        port.state = wanted.state
      }
      return data({})
    }
  }
  if (path === '/axis-cgi/basicdeviceinfo.cgi' && request.method === 'getAllProperties') return data({ propertyList: { ProdNbr: 'P8221', ProdFullName: 'AXIS P8221 Network I/O Audio Module', ProdShortName: 'AXIS P8221', ProdType: 'Network I/O Audio Module', Brand: 'AXIS', SerialNumber: '00408C000000', Version: '5.51.7' } })
  if (path === '/local/objectanalytics/control.cgi') {
    if (request.method === 'getConfiguration') return data({ scenarios: [{ id: 7, name: 'Gate', type: 'occupancyInArea', objectClassifications: [{ type: 'human' }, { type: 'vehicle' }] }] })
    if (request.method === 'getOccupancy') return request.params.scenario === 7 ? data({ ...device.occupancy, timestamp: new Date().toISOString() }) : error(2004, 'Scenario id does not match any Occupancy in area scenarios for this device')
  }
  return error(2000, 'Unsupported method')
}

function handler(req, res) {
  const url = new URL(req.url, 'http://x')
  const chunks = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', () => {
    const body = Buffer.concat(chunks)
    const send = (status, headers, data) => {
      res.writeHead(status, headers)
      res.end(data)
    }
    const json = (status, value, headers) => send(status, { 'Content-Type': 'application/json', ...headers }, JSON.stringify(value))
    const redirect = (status, to) => send(status, { Location: to, 'Content-Type': 'text/plain' }, 'redirect to ' + to)
    const path = url.pathname
    console.log(new Date().toISOString().slice(11, 23), req.socket.remoteAddress, req.method, req.url, body.length)
    let m
    stats.requests++
    // A login that is right answers 200 with who logged in; any other answers 401 with the challenge.
    const login = (found) => (typeof found === 'string' || Array.isArray(found) ? send(401, { 'WWW-Authenticate': found, 'Content-Type': 'text/plain' }, 'log in first') : json(200, { ok: true, ...found, method: req.method, bodyLength: body.length }))
    const basic = () => (req.headers.authorization === 'Basic ' + Buffer.from('test:secret').toString('base64') ? { user: 'test', basic: true } : 'Basic realm="test realm"')
    if (path === '/auth/stats') {
      const now = { ...stats, old: device.old }
      if (url.searchParams.get('reset')) stats.requests = stats.challenges = 0
      json(200, now)
    } else if (path === '/auth/basic') {
      login(basic())
    } else if (path === '/auth/digest') {
      // ?algorithm=MD5|SHA-256|MD5-sess  ?qop=0 (the old form without qop)  ?named=0 (no algorithm named)  ?uses=n (a nonce is good n times)
      login(digest(req, { user: 'test', password: 'se"cret', algorithm: url.searchParams.get('algorithm') || 'MD5', qop: url.searchParams.get('qop') !== '0', named: url.searchParams.get('named') !== '0', uses: Number(url.searchParams.get('uses') || Infinity) }))
    } else if (path === '/auth/both') {
      // Two header lines: basic, and digest in two strengths. The strongest should be answered.
      const md5 = digest(req, { user: 'test', password: 'se"cret', algorithm: 'SHA-256' })
      login(typeof md5 === 'string' ? ['Basic realm="test realm"', md5.replaceAll('SHA-256', 'MD5') + ', ' + md5] : md5)
    } else if (path === '/auth/redirect') {
      // To the other origin: the login must not travel with it.
      redirect(302, other + '/echo?from=auth')
    } else if (path.startsWith('/axis-cgi/') || path.startsWith('/local/')) {
      const found = digest(req, { user: 'root', password: 'pass', realm: 'AXIS_00408C000000' })
      if (typeof found === 'string') return send(401, { 'WWW-Authenticate': found, 'Content-Type': 'text/html' }, '<html>401 Unauthorized</html>')
      if (req.socket.localPort === port + 1) {
        const action = /^(\d+):([\/\\])$/.exec(url.searchParams.get('action') || '')
        if (path !== '/axis-cgi/io/port.cgi') return send(404, { 'Content-Type': 'text/html' }, '<html>404 Not Found</html>')
        if (!action || !(action[1] in device.old)) return send(200, { 'Content-Type': 'text/plain' }, 'Error: wrong port or action')
        device.old[action[1]] = action[2] === '/'
        return send(200, { 'Content-Type': 'text/plain' }, 'OK')
      }
      let request = null
      try {
        request = JSON.parse(body.toString('utf8'))
      } catch (e) {}
      if (!request) return send(400, { 'Content-Type': 'text/plain' }, 'not JSON')
      json(200, axis(path, request))
    } else if (path === '/echo') {
      let sum = 0
      for (const b of body) sum = (sum + b) % 65536
      // What arrived: method, headers, body. `remote` is the caller's address as this server sees it.
      json(200, { method: req.method, url: req.url, headers: req.headers, body: body.length <= 4096 ? body.toString('utf8') : null, bodyLength: body.length, bodySum: sum, remote: req.socket.remoteAddress }, { 'X-Dup': ['one', 'two'], 'Set-Cookie': 'session=abc; Path=/' })
    } else if ((m = /^\/status\/(\d{3})$/.exec(path))) {
      send(Number(m[1]), { 'Content-Type': 'text/plain' }, Number(m[1]) === 204 || Number(m[1]) === 304 ? undefined : 'status ' + m[1])
    } else if ((m = /^\/redirect\/(\d+)$/.exec(path))) {
      // A chain of n redirects: /redirect/3 -> /redirect/2 -> /redirect/1 -> /echo
      redirect(302, Number(m[1]) > 1 ? '/redirect/' + (Number(m[1]) - 1) : '/echo?end=1')
    } else if ((m = /^\/redirect-with\/(\d{3})$/.exec(path))) {
      redirect(Number(m[1]), '/echo?after=' + m[1])
    } else if (path === '/redirect-loopback') {
      redirect(302, 'http://127.0.0.1:2719/api/info')
    } else if (path === '/redirect-localhost') {
      redirect(302, 'http://localhost:2719/api/info')
    } else if (path === '/redirect-vapix') {
      redirect(302, 'http://127.0.0.12/axis-cgi/param.cgi?action=list&group=Brand')
    } else if (path === '/redirect-to') {
      // To any address the test names, for example the camera's own.
      redirect(302, url.searchParams.get('url'))
    } else if (path === '/redirect-ftp') {
      redirect(302, 'ftp://example.com/file.txt')
    } else if (path === '/redirect-other-origin') {
      redirect(302, other + '/echo?origin=other')
    } else if (path === '/slow') {
      setTimeout(() => json(200, { slow: true }), Number(url.searchParams.get('ms') || 3000))
    } else if (path === '/bytes') {
      // n bytes, each byte its position modulo 251. With ?chunked=1 the length is not announced.
      const n = Number(url.searchParams.get('n') || 256)
      const data = Buffer.alloc(n)
      for (let i = 0; i < n; i++) data[i] = i % 251
      if (url.searchParams.get('chunked')) {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' })
        res.write(data.subarray(0, 1000))
        res.end(data.subarray(1000))
      } else send(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': n }, data)
    } else if (path === '/binary') {
      const data = Buffer.alloc(256)
      for (let i = 0; i < 256; i++) data[i] = i
      send(200, { 'Content-Type': 'image/x-test' }, data)
    } else if (path === '/many-headers') {
      const headers = { 'Content-Type': 'text/plain' }
      for (let i = 0; i < 150; i++) headers['X-Many-' + i] = 'v'
      send(200, headers, 'many')
    } else {
      send(404, { 'Content-Type': 'text/plain' }, 'not found')
    }
  })
}

const servers = [http.createServer(handler).listen(port, address), http.createServer(handler).listen(port + 1, address)]
if (keyFile && certFile) servers.push(https.createServer({ key: readFileSync(keyFile), cert: readFileSync(certFile) }, handler).listen(port + 2, address))
console.log('test server on http://' + address + ':' + port + ' and :' + (port + 1) + (servers.length > 2 ? ', https on :' + (port + 2) : ''))
process.on('SIGINT', () => process.exit(0))
process.on('SIGTERM', () => process.exit(0))

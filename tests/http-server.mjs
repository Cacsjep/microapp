// A tiny HTTP server for tests/http.js. It runs on this PC and the camera calls it.
//   node tests/http-server.mjs <address> [port] [key.pem cert.pem]
// It listens on <address>:<port> (default 28719) and on <port>+1 (a second origin, for the
// redirect that changes host). With a key and a certificate it also serves https on <port>+2
// (a self-signed certificate, for the certificate check). Stop it with Ctrl+C.
import http from 'node:http'
import https from 'node:https'
import { readFileSync } from 'node:fs'

const address = process.argv[2]
const port = Number(process.argv[3] || 28719)
const [keyFile, certFile] = process.argv.slice(4)
if (!address) {
  console.error('usage: node tests/http-server.mjs <address> [port] [key.pem cert.pem]')
  process.exit(2)
}
const other = 'http://' + address + ':' + (port + 1)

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
    if (path === '/echo') {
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

// http: the global object scripts see. Keep it in step with wit/deps/http/http.wit, from which
// the editor's completion and docs are generated.
(function (host, lib) {
  'use strict'
  const given = (v) => v !== undefined && v !== null
  // Headers are an object of names and text values: { Accept: "application/json" }. Left out: null.
  const headers = (v, what) => {
    if (!given(v)) return null
    if (typeof v !== 'object' || Array.isArray(v) || v instanceof Uint8Array) throw new TypeError(what + ' must be an object of header names and values')
    const out = {}
    for (const key of Object.keys(v)) out[key] = lib.str(v[key], what + '.' + key)
    return out
  }
  // A body is text or bytes.
  const body = (v, what) => {
    if (typeof v === 'string') return v
    if (v instanceof Uint8Array) return lib.bytes(v, what)
    throw new TypeError(what + ' must be text or a Uint8Array')
  }
  const flag = (v, what) => {
    if (typeof v !== 'boolean') throw new TypeError(what + ' must be true or false')
    return v
  }
  const KEYS = ['url', 'method', 'headers', 'body', 'timeoutMs', 'insecure', 'auth']
  // A login: { user, password, type }.
  const auth = (a) => {
    if (typeof a !== 'object' || Array.isArray(a)) throw new TypeError('options.auth must be an object such as { user: "root", password: "..." }')
    for (const key of Object.keys(a)) if (!['user', 'password', 'type'].includes(key)) throw new TypeError('options.auth.' + key + ' is not an option (the options are user, password, type)')
    return { user: lib.str(a.user, 'options.auth.user'), password: lib.str(a.password, 'options.auth.password'), type: given(a.type) ? lib.str(a.type, 'options.auth.type') : null }
  }
  // The native side gets every key, null when not given. A key that is no option is a typing
  // mistake ("timeout" for "timeoutMs") and must not pass silently.
  const options = (o) => {
    if (o === null || typeof o !== 'object' || Array.isArray(o)) throw new TypeError('options must be an object such as { url: "https://..." }')
    for (const key of Object.keys(o)) if (!KEYS.includes(key)) throw new TypeError('options.' + key + ' is not an option (the options are ' + KEYS.join(', ') + ')')
    return {
      url: lib.str(o.url, 'options.url'),
      method: given(o.method) ? lib.str(o.method, 'options.method') : null,
      headers: headers(o.headers, 'options.headers'),
      body: given(o.body) ? body(o.body, 'options.body') : null,
      timeoutMs: given(o.timeoutMs) ? lib.num(o.timeoutMs, 'options.timeoutMs') : null,
      insecure: given(o.insecure) ? flag(o.insecure, 'options.insecure') : null,
      auth: given(o.auth) ? auth(o.auth) : null,
    }
  }
  // The response object is read-only, like the error. (The bytes of a Uint8Array stay writable.)
  const response = (r) => {
    if (r[0]) {
      Object.freeze(r[1].headers)
      Object.freeze(r[1])
    }
    return lib.pair(r)
  }
  globalThis.http = Object.freeze({
    get: (url, h) => response(host.httpGet(lib.str(url, 'url'), headers(h, 'headers'), false)),
    getBytes: (url, h) => response(host.httpGet(lib.str(url, 'url'), headers(h, 'headers'), true)),
    post: (url, b, contentType, h) => response(host.httpPost(lib.str(url, 'url'), body(b, 'body'), lib.str(contentType, 'contentType'), headers(h, 'headers'))),
    request: (o) => response(host.httpRequest(options(o), false)),
    requestBytes: (o) => response(host.httpRequest(options(o), true)),
  })
})(globalThis.__host, globalThis.__lib)

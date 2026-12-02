// kv: the global object scripts see. Keep it in step with wit/deps/kv/kv.wit, from which the
// editor's completion and docs are generated.
(function (host, lib) {
  'use strict'
  const key = (v) => lib.str(v, 'key')
  // The store holds JSON text. What JSON cannot hold is a mistake in the script, so it throws.
  const json = (v) => {
    let s
    try {
      s = JSON.stringify(v)
    } catch (e) {
      throw new TypeError('value cannot be stored: ' + e.message)
    }
    if (typeof s !== 'string') throw new TypeError('value cannot be stored: ' + (v === undefined ? 'undefined' : typeof v) + ' is not a JSON value')
    return s
  }
  globalThis.kv = Object.freeze({
    get: (k) => {
      const r = host.kvGet(key(k))
      if (r[0]) r[1] = typeof r[1] === 'string' ? JSON.parse(r[1]) : null
      return lib.pair(r)
    },
    set: (k, v) => lib.only(host.kvSet(key(k), json(v))),
    remove: (k) => lib.only(host.kvRemove(key(k))),
    keys: () => lib.pair(host.kvKeys()),
  })
})(globalThis.__host, globalThis.__lib)

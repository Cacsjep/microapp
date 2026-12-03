// db: the global object scripts see. Keep it in step with wit/deps/db/db.wit, from which the
// editor's completion and docs are generated.
(function (host, lib) {
  'use strict'
  const name = (v) => lib.str(v, 'name')
  const sql = (v) => lib.str(v, 'sql')
  // The values of the placeholders: a list of text, numbers, Uint8Arrays and null. Left out: null.
  const params = (v) => {
    if (v === undefined || v === null) return null
    if (!Array.isArray(v)) throw new TypeError('params must be a list of values, such as ["door", 3]')
    for (let i = 0; i < v.length; i++) {
      const x = v[i]
      const what = 'params[' + i + ']'
      if (x === null || typeof x === 'string') continue
      if (typeof x === 'number') lib.num(x, what)
      else if (x instanceof Uint8Array) lib.bytes(x, what)
      else if (typeof x === 'boolean') throw new TypeError(what + ' is ' + x + ', which is not an SQL value: pass 1 or 0')
      else throw new TypeError(what + ' must be text, a number, a Uint8Array or null')
    }
    return v
  }
  // What a statement changed is read-only, like the error. The rows of a query are plain objects.
  const done = (r) => {
    if (r[0]) Object.freeze(r[1])
    return lib.pair(r)
  }
  const listed = (r) => {
    if (r[0]) r[1].forEach(Object.freeze)
    return lib.pair(r)
  }
  globalThis.db = Object.freeze({
    open: (n) => lib.only(host.dbOpen(name(n))),
    exec: (n, s, p) => done(host.dbExec(name(n), sql(s), params(p))),
    query: (n, s, p) => lib.pair(host.dbQuery(name(n), sql(s), params(p))),
    close: (n) => lib.only(host.dbClose(name(n))),
    list: () => listed(host.dbList()),
    remove: (n) => lib.only(host.dbRemove(name(n))),
  })
})(globalThis.__host, globalThis.__lib)

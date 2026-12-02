// param: the global object scripts see. Keep it in step with wit/deps/param/param.wit, from which
// the editor's completion and docs are generated.
(function (host, lib) {
  'use strict'
  globalThis.param = Object.freeze({
    get: (name) => lib.pair(host.paramGet(lib.str(name, 'name'))),
    set: (name, value) => lib.only(host.paramSet(lib.str(name, 'name'), lib.str(value, 'value'))),
  })
})(globalThis.__host, globalThis.__lib)

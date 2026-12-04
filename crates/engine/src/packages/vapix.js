// vapix: the global object scripts see. Keep it in step with wit/deps/vapix/vapix.wit, from which
// the editor's completion and docs are generated.
(function (host, lib) {
  'use strict'
  // The response object is read-only, like the error.
  const response = (r) => {
    if (r[0]) Object.freeze(r[1])
    return lib.pair(r)
  }
  globalThis.vapix = Object.freeze({
    get: (path) => response(host.vapixGet(lib.str(path, 'path'))),
    post: (path, body, contentType) => response(host.vapixPost(lib.str(path, 'path'), lib.str(body, 'body'), lib.str(contentType, 'contentType'))),
    postBytes: (path, body, contentType) => response(host.vapixPostBytes(lib.str(path, 'path'), lib.bytes(body, 'body'), lib.str(contentType, 'contentType'))),
    getBytes: (path) => response(host.vapixGetBytes(lib.str(path, 'path'))),
  })
})(globalThis.__host, globalThis.__lib)

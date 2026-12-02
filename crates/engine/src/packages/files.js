// files: the global object scripts see. Keep it in step with wit/deps/files/files.wit, from which
// the editor's completion and docs are generated.
(function (host, lib) {
  'use strict'
  const path = (v) => lib.str(v, 'path')
  const text = (v) => lib.str(v, 'text')
  // The entries are read-only, like the error.
  const entries = (r) => {
    if (r[0]) r[1].forEach(Object.freeze)
    return lib.pair(r)
  }
  globalThis.files = Object.freeze({
    read: (p) => lib.pair(host.filesRead(path(p))),
    write: (p, t) => lib.only(host.filesWrite(path(p), text(t))),
    append: (p, t) => lib.only(host.filesAppend(path(p), text(t))),
    // The folder may be left out: everything is listed then.
    list: (folder) => entries(host.filesList(folder === undefined ? '' : lib.str(folder, 'folder'))),
    remove: (p) => lib.only(host.filesRemove(path(p))),
    readBytes: (p) => lib.pair(host.filesReadBytes(path(p))),
    writeBytes: (p, b) => lib.only(host.filesWriteBytes(path(p), lib.bytes(b, 'bytes'))),
  })
})(globalThis.__host, globalThis.__lib)

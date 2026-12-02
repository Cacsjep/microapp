// storage: the global object scripts see. Keep it in step with wit/deps/storage/storage.wit, from
// which the editor's completion and docs are generated.
(function (host, lib) {
  'use strict'
  const id = (v) => lib.str(v, 'id')
  const name = (v) => lib.str(v, 'name')
  const text = (v) => lib.str(v, 'text')
  globalThis.storage = Object.freeze({
    disks: () => lib.pair(host.storageDisks()),
    write: (i, n, t) => lib.only(host.storageWrite(id(i), name(n), text(t))),
    append: (i, n, t) => lib.only(host.storageAppend(id(i), name(n), text(t))),
    read: (i, n) => lib.pair(host.storageRead(id(i), name(n))),
    files: (i) => lib.pair(host.storageFiles(id(i))),
    remove: (i, n) => lib.only(host.storageRemove(id(i), name(n))),
    free: (i) => lib.pair(host.storageFree(id(i))),
    readBytes: (i, n) => lib.pair(host.storageReadBytes(id(i), name(n))),
    writeBytes: (i, n, b) => lib.only(host.storageWriteBytes(id(i), name(n), lib.bytes(b, 'bytes'))),
  })
})(globalThis.__host, globalThis.__lib)

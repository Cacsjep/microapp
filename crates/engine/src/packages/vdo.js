// vdo: the global object scripts see. Keep it in step with wit/deps/vdo/vdo.wit, from which the
// editor's completion and docs are generated.
(function (host, lib) {
  'use strict'
  // The numbers of a call, checked, as one list for the native function.
  const nums = (names, values) => names.map((name, i) => lib.num(values[i], name))
  globalThis.vdo = Object.freeze({
    channels: () => lib.pair(host.vdoChannels()),
    snapshot: (channel, width, height, name) =>
      lib.pair(host.vdoSnapshot(nums(['channel', 'width', 'height'], [channel, width, height]), lib.str(name, 'name'))),
    snapshotTo: (disk, channel, width, height, name) =>
      lib.pair(host.vdoSnapshotTo(lib.str(disk, 'disk'), nums(['channel', 'width', 'height'], [channel, width, height]), lib.str(name, 'name'))),
    frame: (channel) => lib.pair(host.vdoFrame(lib.num(channel, 'channel'))),
    grid: (channel, columns, rows) => lib.pair(host.vdoGrid(nums(['channel', 'columns', 'rows'], [channel, columns, rows]))),
  })
})(globalThis.__host, globalThis.__lib)

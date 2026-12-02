// overlay: the global object scripts see. Keep it in step with wit/deps/overlay/overlay.wit, from
// which the editor's completion and docs are generated.
(function (host, lib) {
  'use strict'
  // The numbers of a call, checked, as one list for the native function.
  const nums = (names, values) => names.map((name, i) => lib.num(values[i], name))
  globalThis.overlay = Object.freeze({
    add: (x, y, width, height) => lib.pair(host.overlayAdd(nums(['x', 'y', 'width', 'height'], [x, y, width, height]))),
    text: (id, x, y, text, size, color) =>
      lib.only(host.overlayText(nums(['id', 'x', 'y', 'size'], [id, x, y, size]), lib.str(text, 'text'), lib.str(color, 'color'))),
    rect: (id, x, y, width, height, color, line) =>
      lib.only(host.overlayRect(nums(['id', 'x', 'y', 'width', 'height', 'line'], [id, x, y, width, height, line]), lib.str(color, 'color'))),
    line: (id, x1, y1, x2, y2, color, width) =>
      lib.only(host.overlayLine(nums(['id', 'x1', 'y1', 'x2', 'y2', 'width'], [id, x1, y1, x2, y2, width]), lib.str(color, 'color'))),
    clear: (id) => lib.only(host.overlayClear(lib.num(id, 'id'))),
    show: (id) => lib.only(host.overlayShow(lib.num(id, 'id'))),
    move: (id, x, y) => lib.only(host.overlayMove(nums(['id', 'x', 'y'], [id, x, y]))),
    remove: (id) => lib.only(host.overlayRemove(lib.num(id, 'id'))),
  })
})(globalThis.__host, globalThis.__lib)

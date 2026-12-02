// Core script glue. Runs first in every run: makes `log` and `console`, and the helpers in `__lib`
// that the package glue files (packages/<name>.js) use. The engine removes `__host` and `__lib`
// after the last package glue has run.
(function (host) {
  'use strict'
  const g = globalThis

  // Text as it is, everything else as JSON; what JSON cannot show falls back to String().
  function text(v) {
    if (typeof v === 'string') return v
    if (v instanceof Error) return v.stack ? v.name + ': ' + v.message + '\n' + v.stack.trimEnd() : v.name + ': ' + v.message
    if (v === undefined || typeof v === 'function' || typeof v === 'symbol' || typeof v === 'bigint') return String(v)
    try {
      const s = JSON.stringify(v)
      return s === undefined ? String(v) : s
    } catch (e) {
      return String(v)
    }
  }
  const line = (level) => (...values) => { host.log(level, values.map(text)) }
  const log = { debug: line(0), info: line(1), warn: line(2), error: line(3) }
  g.log = Object.freeze(log)
  g.console = Object.freeze({ debug: log.debug, log: log.info, info: log.info, warn: log.warn, error: log.error })

  // Go style (see the spec, "Error handling in scripts"). A native function answers
  // [true, value] or [false, message, code] (packages::answer in Rust). Scripts get:
  //   pair(r)  ->  [value, null] or [null, err]     for a call that has a value and can fail
  //   only(r)  ->  null or err                      for a call that has no value and can fail
  const err = (r) => Object.freeze({ code: r[2], message: r[1] })
  const lib = (g.__lib = {
    pair: (r) => (r[0] ? [r[1], null] : [null, err(r)]),
    only: (r) => (r[0] ? null : err(r)),
    // Argument checks. A wrong argument type is a mistake in the script, so it throws.
    str: (v, what) => {
      if (typeof v !== 'string') throw new TypeError(what + ' must be text')
      return v
    },
    num: (v, what) => {
      if (typeof v !== 'number' || !Number.isFinite(v)) throw new TypeError(what + ' must be a number')
      return v
    },
    bytes: (v, what) => {
      if (!(v instanceof Uint8Array)) throw new TypeError(what + ' must be a Uint8Array')
      // A detached array (its buffer went away with ArrayBuffer.prototype.transfer) has no bytes
      // any more; taken as it is, it would be sent as an empty body without a word.
      if (v.buffer.detached) throw new TypeError(what + ' is detached: its buffer was transferred')
      return v
    },
    text,
  })

  // Promises that were rejected and that nothing handles: an async function that throws without
  // anyone awaiting it. The engine tells `__rejection` about each one (and again when a handler is
  // attached later), and ends the run with the error when one is still unhandled after the jobs ran.
  const unhandled = new Map()
  Object.defineProperty(g, '__rejection', {
    value: (promise, reason, handled) => {
      if (handled) unhandled.delete(promise)
      else unhandled.set(promise, reason)
    },
  })
  lib.rejected = () => {
    for (const reason of unhandled.values()) {
      unhandled.clear()
      return [reason]
    }
    return null
  }

  // Timers. QuickJS has none of its own; the engine's run loop (lib.rs) asks `timersNext` how long
  // to wait and then calls `timersFire`. A run goes on while a timer is pending.
  const timers = new Map()
  let lastId = 0
  // A steady clock from the host: timers must not move when the camera's time of day is set.
  const now = () => host.now()
  const add = (fn, ms, args, every) => {
    if (typeof fn !== 'function') throw new TypeError('The first argument must be a function')
    const wait = Math.max(0, Number(ms) || 0)
    timers.set(++lastId, { at: now() + wait, fn, args, every: every ? Math.max(1, wait) : 0 })
    return lastId
  }
  g.setTimeout = (fn, ms, ...args) => add(fn, ms, args, false)
  g.setInterval = (fn, ms, ...args) => add(fn, ms, args, true)
  g.clearTimeout = g.clearInterval = (id) => { timers.delete(id) }
  // Waits, blocking the script. Stop ends the wait at once.
  g.sleep = (ms) => { host.sleep(Math.min(0xffffffff, Math.max(0, Math.floor(lib.num(ms, 'ms'))))) }
  lib.timersNext = () => {
    if (!timers.size) return -1
    let at = Infinity
    for (const t of timers.values()) at = Math.min(at, t.at)
    // The engine waits at most a minute at a time; it simply asks again.
    return Math.min(60000, Math.max(0, Math.ceil(at - now())))
  }
  lib.timersFire = () => {
    const t0 = now()
    const due = [...timers].filter(([, t]) => t.at <= t0).sort((a, b) => a[1].at - b[1].at)
    for (const [id, t] of due) {
      if (!timers.has(id)) continue // cleared by an earlier callback of this round
      if (t.every) t.at = Math.max(t0 + 1, t.at + t.every)
      else timers.delete(id)
      t.fn(...t.args)
    }
  }
})(globalThis.__host)

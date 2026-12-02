// Web-standard globals that pasted snippets assume and QuickJS does not have: TextEncoder,
// TextDecoder, crypto, structuredClone (web_core.js) and URL, URLSearchParams (web_url.js).
// (atob, btoa, DOMException, queueMicrotask and performance are QuickJS's own.)
// This file runs right after glue.js in every run, so it does as little as possible: each name is
// a getter on globalThis, and the file behind it is only compiled when a script first touches it.
(function (host) {
  'use strict'
  const g = globalThis
  const evaluate = g.eval
  const shared = {}
  const plain = (name, value) => Object.defineProperty(g, name, { value, writable: true, configurable: true, enumerable: false })
  // The globals `names` come from `source`; `needs` loads what that file builds on.
  const lazy = (source, names, needs) => {
    let made = null
    const load = () => {
      if (made) return
      if (needs) needs()
      made = evaluate(source)(host, shared)
      for (const name of names) {
        // Not where the script has put a value of its own.
        const now = Object.getOwnPropertyDescriptor(g, name)
        if (now && now.get) plain(name, made[name])
      }
    }
    for (const name of names) {
      Object.defineProperty(g, name, {
        configurable: true,
        enumerable: false,
        get() {
          load()
          return made[name]
        },
        set(value) {
          plain(name, value)
        },
      })
    }
    return load
  }
  const core = lazy(host.webCore, ['TextEncoder', 'TextDecoder', 'crypto', 'structuredClone'])
  lazy(host.webUrl, ['URL', 'URLSearchParams'], core)
})(globalThis.__host)

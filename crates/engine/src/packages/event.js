// event: the global object scripts see. Keep it in step with wit/deps/event/event.wit, from which
// the editor's completion and docs are generated.
(function (host, lib) {
  'use strict'
  // Keys and values are an object: { "tnsaxis:topic1": "Hello", count: 3, active: null }.
  const values = (v, what) => {
    if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new TypeError(what + ' must be an object of keys and values')
    for (const key of Object.keys(v)) {
      const x = v[key]
      const ok = x === null || typeof x === 'string' || typeof x === 'boolean' || (typeof x === 'number' && Number.isFinite(x))
      if (!ok) throw new TypeError(what + '.' + key + ' must be text, a number, true, false or null')
    }
    return v
  }
  const flag = (v, what) => {
    if (typeof v !== 'boolean') throw new TypeError(what + ' must be true or false')
    return v
  }
  const taken = (r) => {
    if (r[0] && r[1]) {
      Object.freeze(r[1].values)
      Object.freeze(r[1])
    }
    return lib.pair(r)
  }
  globalThis.event = Object.freeze({
    declare: (v, stateless) => lib.pair(host.eventDeclare(values(v, 'values'), flag(stateless, 'stateless'))),
    send: (id, v) => lib.only(host.eventSend(lib.num(id, 'id'), values(v, 'values'))),
    undeclare: (id) => lib.only(host.eventUndeclare(lib.num(id, 'id'))),
    subscribe: (filter) => lib.pair(host.eventSubscribe(values(filter, 'filter'))),
    wait: (sub, ms) => taken(host.eventWait(lib.num(sub, 'sub'), lib.num(ms, 'ms'))),
    unsubscribe: (sub) => lib.only(host.eventUnsubscribe(lib.num(sub, 'sub'))),
  })
})(globalThis.__host, globalThis.__lib)

// datahub: the global object scripts see. Keep it in step with wit/deps/datahub/datahub.wit, from
// which the editor's completion and docs are generated.
(function (host, lib) {
  'use strict'
  globalThis.datahub = Object.freeze({
    topics: () => lib.pair(host.datahubTopics()),
    describe: (topic) => lib.pair(host.datahubDescribe(lib.str(topic, 'topic'))),
    subscribe: (topic) => lib.pair(host.datahubSubscribe(lib.str(topic, 'topic'))),
    wait: (sub, ms) => lib.pair(host.datahubWait(lib.num(sub, 'sub'), lib.num(ms, 'ms'))),
    unsubscribe: (sub) => lib.only(host.datahubUnsubscribe(lib.num(sub, 'sub'))),
    writer: (topic) => lib.pair(host.datahubWriter(lib.str(topic, 'topic'))),
    publish: (writer, data) => lib.only(host.datahubPublish(lib.num(writer, 'writer'), lib.str(data, 'data'))),
    close: (writer) => lib.only(host.datahubClose(lib.num(writer, 'writer'))),
  })
})(globalThis.__host, globalThis.__lib)

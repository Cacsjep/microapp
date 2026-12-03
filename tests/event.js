// Test of the event package: every function, on an own event and on a device event.
//   node scripts/camrun.mjs tests/event.js
import { test, assert, summary } from "std/test";

// 1. An own event: declare, subscribe, send, wait.
const topic = { "tnsaxis:topic0": "CameraApplicationPlatform", "tnsaxis:topic1": "MicroServicesTest" };
const [id, e1] = event.declare({ ...topic, count: 0, ratio: 0.5, name: "start", on: false }, true);
const [sub, e2] = event.subscribe({ ...topic, count: null, ratio: null, name: null, on: null });
test("declare and subscribe", () => {
  assert.noError(e1, "declare");
  assert.equal(typeof id, "number", "the id of the event");
  assert.noError(e2, "subscribe");
  assert.equal(typeof sub, "number", "the id of the subscription");
});

if (id !== null && sub !== null) {
  test("an own event: send, wait", () => {
    assert.equal(event.wait(sub, 300), [null, null], "wait without an event returns null");
    assert.noError(event.send(id, { count: 7, ratio: 2, name: "hello", on: true }), "send");
    const [ev, err] = event.wait(sub, 3000);
    assert.noError(err, "wait");
    assert.ok(ev !== null, "wait gets the event");
    const v = ev.values;
    assert.ok(v.count === 7 && v.ratio === 2 && v.name === "hello" && v.on === true && v["tnsaxis:topic1"] === "MicroServicesTest", "values, got " + JSON.stringify(v));
    assert.ok(Math.abs(ev.time - Date.now()) < 60000, "time, got " + new Date(ev.time).toISOString());
  });

  // A filter on a value: only count 2 passes.
  const [two, e5] = event.subscribe({ ...topic, count: 2 });
  test("a filter on a value: only count 2 passes", () => {
    assert.noError(e5, "subscribe with a value filter");
    event.send(id, { count: 1, ratio: 1.5, name: "a", on: false });
    event.send(id, { count: 2, ratio: 2.5, name: "b", on: false });
    const [ev2] = event.wait(two, 3000);
    assert.ok(ev2 !== null && ev2.values.count === 2, "the filter passes only count 2, got " + JSON.stringify(ev2));
    const [ev3] = event.wait(two, 300);
    assert.equal(ev3, null, "and nothing else");
    // The first subscription has both, in order.
    const [a] = event.wait(sub, 2000);
    const [b] = event.wait(sub, 2000);
    assert.ok(a !== null && b !== null && a.values.name === "a" && b.values.name === "b" && b.values.ratio === 2.5, "events are kept in order, got " + JSON.stringify([a && a.values, b && b.values]));
  });

  // 2. Errors come back as values.
  test("errors come back as values, a wrong argument type throws", () => {
    assert.isError(event.send(9999, { count: 1 }), "send with a wrong id");
    assert.isError(event.wait(9999, 0)[1], "wait with a wrong id");
    assert.isError(event.unsubscribe(9999), "unsubscribe with a wrong id");
    assert.isError(event.undeclare(9999), "undeclare with a wrong id");
    let thrown = null;
    try {
      // @ts-expect-error
      event.subscribe("x");
    } catch (e) {
      thrown = e;
    }
    assert.ok(thrown instanceof TypeError, 'subscribe("x") must throw a TypeError');
  });

  // 3. Release.
  test("release: unsubscribe, undeclare", () => {
    if (two !== null) assert.noError(event.unsubscribe(two), "unsubscribe of the filter");
    assert.noError(event.unsubscribe(sub), "unsubscribe");
    assert.noError(event.undeclare(id), "undeclare");
    assert.isError(event.send(id, { count: 1 }), "send after undeclare");
  });
}

// 4. A device event. The state of virtual input 1 is a state, so the subscription gets the
// current state at once, without anything being triggered.
test("a device event: the current state of virtual input 1", () => {
  const dev = assert.value(event.subscribe({ "tns1:topic0": "Device", "tnsaxis:topic1": "IO", "tnsaxis:topic2": "VirtualInput", port: 1, active: null }), "subscribe to a device event");
  const [state, err] = event.wait(dev, 3000);
  assert.noError(err, "wait");
  assert.ok(state !== null && typeof state.values.active === "boolean", "the current state, got " + JSON.stringify(state));
  // Left open on purpose: the host releases it when the script ends.
});

if (summary().failed) throw new Error("event test failed");

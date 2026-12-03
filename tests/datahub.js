// Test of the datahub package: every function, plus the error cases. Run it with
//   node scripts/camrun.mjs tests/datahub.js
import { test, assert, summary } from "std/test";

const OWN = "acap.microservices.topic2";
const DEVICE = "com.axis.device.cpu.utilization.v1";
/** @param {string[]} list */
const own = (list) => list.filter((t) => t.startsWith("acap."));
/** An error as text for a message. @param {{ code: number, message: string } | null} err */
const say = (err) => (err ? err.message + " (code " + err.code + ")" : "no error");

test("topics and describe", () => {
  const list = assert.value(datahub.topics(), "topics");
  log.info(list.length + " topics");
  for (const t of list) log.info("      " + t);
  assert.ok(Array.isArray(list) && list.length > 0, "topics() gives a list");
  assert.equal(own(list), [], "no topic of a script is left from an earlier run");
  const def = assert.value(datahub.describe(DEVICE), "describe(" + DEVICE + ")");
  const parsed = JSON.parse(def);
  log.info("describe: " + parsed.description);
  assert.ok(parsed !== null, "describe(" + DEVICE + ") is JSON");
  const [noDef, noDefErr] = datahub.describe("com.example.nothing.here");
  assert.ok(noDef === null && noDefErr !== null && noDefErr.code === 1007, "describe of an unknown topic is an error with code 1007, got " + say(noDefErr));
});

// A topic of the device that publishes about once a second.
test("a device topic: subscribe, wait, unsubscribe", () => {
  const dev = assert.value(datahub.subscribe(DEVICE), "subscribe(" + DEVICE + ")");
  assert.equal(typeof dev, "number", "the id is a number");
  const [msg, err] = datahub.wait(dev, 4000);
  assert.noError(err, "wait");
  assert.ok(msg !== null, "wait() gives a device message within 4 s");
  log.info("message: " + msg.data.slice(0, 120));
  assert.equal(msg.topic, DEVICE, "its topic");
  assert.ok(Math.abs(Date.now() - msg.time) < 60000, "its time is the current time, got " + new Date(msg.time).toISOString());
  assert.noError(datahub.unsubscribe(dev), "unsubscribe(sub)");
  const [gone, goneErr] = datahub.wait(dev, 0);
  assert.ok(gone === null && goneErr !== null, "wait() after unsubscribe is an error");
  assert.isError(datahub.unsubscribe(dev), "a second unsubscribe");
});

// Publish and subscribe on an own topic.
const [sub, subErr] = datahub.subscribe(OWN);
const [out, outErr] = datahub.writer(OWN);
test("an own topic: subscribe before it exists, writer", () => {
  assert.noError(subErr, "subscribe(" + OWN + ") before the topic exists");
  assert.noError(outErr, "writer(" + OWN + ")");
  assert.equal(typeof out, "number", "the writer id is a number");
});
if (sub !== null && out !== null) {
  test("publish: three messages arrive in order", () => {
    assert.ok((datahub.topics()[0] || []).includes(OWN), "the topic exists while the writer is open");
    const sent = Date.now();
    for (let n = 1; n <= 3; n++) assert.noError(datahub.publish(out, JSON.stringify({ n, text: "hello åäö" })), "publish " + n);
    const got = [];
    let first = null;
    for (let i = 0; i < 3; i++) {
      const [msg, err] = datahub.wait(sub, 2000);
      if (err || !msg) break;
      first = first || msg;
      got.push(JSON.parse(msg.data).n);
    }
    assert.equal(got, [1, 2, 3], "the three messages arrive in order");
    assert.ok(first, "a first message");
    assert.ok(first.topic === OWN && JSON.parse(first.data).text === "hello åäö" && Math.abs(first.time - sent) < 5000 && first.dropped === 0, "topic, text and time come back, got " + first.data + " " + new Date(first.time).toISOString());
  });

  test("wait: returns at once with 0, waits when nothing comes", () => {
    const t0 = Date.now();
    const [none, zeroErr] = datahub.wait(sub, 0);
    const took = Date.now() - t0;
    assert.ok(none === null && zeroErr === null && took < 100, "wait(sub, 0) returns at once, took " + took + " ms");
    const t1 = Date.now();
    datahub.wait(sub, 300);
    const waited = Date.now() - t1;
    assert.ok(waited >= 280 && waited < 600, "wait(sub, 300) waits 300 ms when nothing comes, took " + waited + " ms");
  });

  // A slow reader: the queue keeps the newest 64 messages and counts the rest.
  test("100 unread messages: the newest 64 are kept", () => {
    for (let n = 1; n <= 100; n++) datahub.publish(out, JSON.stringify({ n }));
    sleep(500);
    let count = 0, dropped = 0, firstN = 0, lastN = 0;
    for (;;) {
      const [msg] = datahub.wait(sub, 200);
      if (!msg) break;
      count++;
      dropped += msg.dropped;
      lastN = JSON.parse(msg.data).n;
      firstN = firstN || lastN;
    }
    log.info(count + " read, " + dropped + " dropped, n " + firstN + " to " + lastN);
    assert.equal([count, dropped, firstN, lastN], [64, 36, 37, 100], "read, dropped, first n, last n");
  });

  test("publish: error cases", () => {
    assert.isError(datahub.publish(out, "{ not json }"), "publish of text that is not JSON");
    const notObject = datahub.publish(out, "42");
    assert.ok(notObject !== null && notObject.code === 0, "publish of a JSON value that is not an object is an error with code 0, got " + say(notObject));
    assert.isError(datahub.publish(sub, "{}"), "publish with a subscription id");
  });

  // A second writer for the same topic; the topic stays until the last one closes.
  test("a second writer: the topic stays until the last one closes", () => {
    const [out2, out2Err] = datahub.writer(OWN);
    assert.noError(datahub.close(out), "close(first writer)");
    assert.noError(out2Err, "a second writer for the same topic");
    assert.ok((datahub.topics()[0] || []).includes(OWN), "the topic is still there");
    assert.noError(datahub.publish(out2, JSON.stringify({ n: 101 })), "publish with the second writer");
    const [msg] = datahub.wait(sub, 2000);
    assert.ok(msg !== null && JSON.parse(msg.data).n === 101, "and it arrives");
    assert.noError(datahub.close(out2), "close(second writer)");
    assert.ok(!(datahub.topics()[0] || []).includes(OWN), "the topic is gone after the last close");
    assert.isError(datahub.close(out), "a second close");
    assert.isError(datahub.publish(out, "{}"), "publish after close");
  });
}

test("writer and subscribe: error cases", () => {
  const [w1, e1] = datahub.writer("com.example.mine");
  assert.ok(w1 === null && e1 !== null && e1.code === 0, "writer outside acap.microservices. is an error with code 0, got " + say(e1));
  const [w2, e2] = datahub.writer("acap.microservices.not_in_the_manifest");
  if (e2) {
    assert.ok(w2 === null && e2.code === 1023, "writer for an own topic that the manifest does not name is refused with 1023, got " + say(e2));
  } else {
    log.warn("note  this device lets the app publish on any topic below acap.microservices. (newer AXIS OS)");
    datahub.close(w2);
  }
  const [w3, e3] = datahub.writer("");
  assert.ok(w3 === null && e3 !== null, "writer with an empty topic is an error");
  const [s1, e4] = datahub.subscribe("");
  assert.ok(s1 === null && e4 !== null, "subscribe with an empty topic is an error");
  const [s2, e5] = datahub.subscribe("not a valid topic!");
  assert.ok(s2 === null && e5 !== null, "subscribe with a bad topic name is an error");
  const [ghost, ghostErr] = datahub.subscribe("com.example.does_not_exist.v1");
  if (ghostErr) {
    log.info("note  an unknown topic is refused: " + say(ghostErr));
  } else {
    assert.equal(datahub.wait(ghost, 300), [null, null], "an unknown topic is accepted and stays silent");
  }
});

test("a wrong argument type throws a TypeError", () => {
  /** @type {[string, () => unknown][]} */
  const calls = [
    // @ts-expect-error
    ['wait("1", 100)', () => datahub.wait("1", 100)],
    // @ts-expect-error
    ["subscribe(1)", () => datahub.subscribe(1)],
    // @ts-expect-error
    ["publish(1, { n: 1 })", () => datahub.publish(1, { n: 1 })],
  ];
  for (const [name, call] of calls) {
    let thrown = null;
    try {
      call();
    } catch (e) {
      thrown = e;
    }
    assert.ok(thrown instanceof TypeError, name + " must throw a TypeError");
  }
});

// Left open on purpose: the end of the run must close them and remove the topic. The next run of
// this test sees it in "no topic of a script is left from an earlier run".
test("a writer and a subscription are left open for the end of the run", () => {
  assert.noError(datahub.writer("acap.microservices.topic16")[1], "writer");
  assert.noError(datahub.subscribe("acap.microservices.topic16")[1], "subscribe");
});

if (summary().failed) throw new Error("datahub test failed");

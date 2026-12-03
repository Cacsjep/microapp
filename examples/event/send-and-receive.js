// Declare an event of our own, subscribe to it, send it three times and read what arrives.
const topic = { "tnsaxis:topic0": "CameraApplicationPlatform", "tnsaxis:topic1": "MicroServicesExample" };
const [id, err] = event.declare({ ...topic, count: 0 }, true);
if (err) throw new Error(err.message);
// `count: null` asks for the value of count, whatever it is.
const [sub, failed] = event.subscribe({ ...topic, count: null });
if (failed) throw new Error(failed.message);
for (let count = 1; count <= 3; count++) {
  event.send(id, { count });
  const [ev] = event.wait(sub, 2000);
  log.info("received", ev ? ev.values.count : "nothing", ev ? new Date(ev.time).toLocaleTimeString() : "");
  sleep(500);
}

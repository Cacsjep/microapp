// Publish messages on a topic of our own and read them back.
// Another script, or another app that may read the topic, receives them the same way.
// The own topics are "acap.microservices.topic1" to "acap.microservices.topic16".
const TOPIC = "acap.microservices.topic1";

// Subscribe first: a message is not stored, so only who listens already gets it.
const [sub, err] = datahub.subscribe(TOPIC);
if (err) throw new Error(err.message);
// The writer creates the topic. It is removed again when the script ends.
const [out, failed] = datahub.writer(TOPIC);
if (failed) throw new Error(failed.message);

for (let count = 1; count <= 3; count++) {
  // The payload is a JSON object.
  datahub.publish(out, JSON.stringify({ text: "hello", count }));
  const [msg] = datahub.wait(sub, 2000);
  if (msg) log.info("received", JSON.parse(msg.data), "sent at", new Date(msg.time).toLocaleTimeString());
  else log.warn("nothing arrived");
  sleep(500);
}

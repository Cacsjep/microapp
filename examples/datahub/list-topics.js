// List the topics of the Device Data Hub with their description and keys.
// A topic with keys carries several series in one, for example one per video channel;
// the key is a field of every message.
const [topics, err] = datahub.topics();
if (err) throw new Error(err.message);
for (const topic of topics) {
  const [text, failed] = datahub.describe(topic);
  if (failed) {
    log.warn(topic, failed.message);
    continue;
  }
  const info = JSON.parse(text);
  const keys = (info.keys || []).map((k) => k.name).join(", ");
  log.info(topic + ": " + (info.description || "no description") + (keys ? " (keys: " + keys + ")" : ""));
}

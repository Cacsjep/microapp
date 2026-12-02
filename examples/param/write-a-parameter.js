// Write one of this app's own parameters and read it back.
const err = param.set("Greeting", "hello at " + new Date().toLocaleTimeString());
if (err) {
  log.error("Could not write: " + err.message);
} else {
  const [value] = param.get("Greeting");
  log.info("Greeting is now: " + value);
}

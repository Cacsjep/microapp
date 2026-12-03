// Read a parameter every two seconds and log it when it changed. Runs until you press Stop.
// Change "Greeting" in the camera's own interface (Apps, Micro Services, settings) to see a new line.
let last = null;
while (true) {
  const [value, err] = param.get("Greeting");
  if (err) {
    log.error(err.message);
    break;
  }
  if (value !== last) {
    log.info("Greeting is now: " + value);
    last = value;
  }
  sleep(2000);
}

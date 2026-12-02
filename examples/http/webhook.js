// Send a message to a webhook: a JSON POST, as chat services and automation tools take it.
// Put the address of your own webhook here. The message leaves the camera and goes there.
const WEBHOOK = "https://hooks.example.com/services/your-webhook";

function notify(text) {
  const body = JSON.stringify({ text: text, time: new Date().toISOString() });
  const [res, err] = http.post(WEBHOOK, body, "application/json");
  if (err) {
    // No usable answer: name not found, no connection, certificate not trusted, timeout.
    log.error("Not sent (" + err.code + "): " + err.message);
    return false;
  }
  if (res.status < 200 || res.status >= 300) {
    log.warn("The webhook answered " + res.status + ": " + res.body.slice(0, 200));
    return false;
  }
  log.info("Sent, the webhook answered " + res.status);
  return true;
}

if (!notify("Hello from the camera")) {
  log.info("Set WEBHOOK at the top of this script to the address of your own webhook.");
}

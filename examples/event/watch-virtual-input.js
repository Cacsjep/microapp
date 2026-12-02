// Watch a device event until you press Stop: virtual input 1.
// Switch it in a browser with /axis-cgi/virtualinput/activate.cgi?schemaversion=1&port=1
// and /axis-cgi/virtualinput/deactivate.cgi?schemaversion=1&port=1, or with the vapix package.
const [sub, err] = event.subscribe({
  "tns1:topic0": "Device",
  "tnsaxis:topic1": "IO",
  "tnsaxis:topic2": "VirtualInput",
  port: 1,
  active: null,
});
if (err) throw new Error(err.message);
while (true) {
  const [ev, failed] = event.wait(sub, 10000);
  if (failed) {
    log.error(failed.message);
    break;
  }
  if (ev) log.info("virtual input 1 is", ev.values.active ? "active" : "inactive");
}

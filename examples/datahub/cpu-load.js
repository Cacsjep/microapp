// Read a topic of the device until you press Stop: the processor load, about once a second.
// datahub.topics() lists what else the device publishes.
const [sub, err] = datahub.subscribe("com.axis.device.cpu.utilization.v1");
if (err) throw new Error(err.message);
while (true) {
  const [msg, failed] = datahub.wait(sub, 5000);
  if (failed) {
    log.error(failed.message);
    break;
  }
  if (!msg) {
    log.debug("nothing in the last 5 seconds");
    continue;
  }
  const cpu = JSON.parse(msg.data);
  log.info(new Date(msg.time).toLocaleTimeString(), "total", cpu.total_utilization + " %", "per core", cpu.core_utilization.join(" "));
}

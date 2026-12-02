// Read facts about the camera with the std/vapix library: who it is, a group of parameters,
// and its I/O ports. Every call gives the value and the error together: check `err` first.
import { deviceInfo, params, ports } from "std/vapix";

const [info, err] = deviceInfo();
if (err) {
  log.error("No device information: " + err.message);
} else {
  log.info(info.name + ", serial " + info.serial + ", AXIS OS " + info.firmware);
}

// A whole group of parameters with one request. The names are the full ones, with "root." in front.
const [network, err2] = params("Network.Bonjour");
if (err2) {
  log.error(err2.message);
} else {
  for (const name of Object.keys(network)) log.info(name + " = " + network[name]);
}

// The I/O ports. "active" means: not in its normal state.
const [list, err3] = ports();
if (err3) {
  log.warn("No I/O ports: " + err3.message);
} else {
  for (const p of list) log.info("Port " + p.port + " (" + p.name + "): " + p.direction + ", " + p.state + (p.active ? ", active" : ""));
}

// Call any of the camera's JSON APIs with `call`: it builds the request, sends it and unwraps
// the answer. An error status and an error inside the answer both arrive as `err`, with the
// API's own code and message.
import { call, ptz } from "std/vapix";

// A method with parameters: ask for two properties only.
const [data, err] = call("/axis-cgi/basicdeviceinfo.cgi", "getProperties", { propertyList: ["ProdShortName", "Version"] });
if (err) {
  log.error(err.code + ": " + err.message);
} else {
  log.info(data.propertyList.ProdShortName + " runs AXIS OS " + data.propertyList.Version);
}

// A method that does not exist: the API's error becomes err.
const [none, err2] = call("/axis-cgi/time.cgi", "noSuchMethod");
if (err2) log.info("As expected: " + err2.code + " " + err2.message);

// A feature the camera may not have gives a clear err instead of a strange answer.
const [position, err3] = ptz.position();
if (err3) {
  log.info("PTZ: " + err3.message);
} else {
  log.info("The camera looks at pan " + position.pan + ", tilt " + position.tilt + ", zoom " + position.zoom);
}

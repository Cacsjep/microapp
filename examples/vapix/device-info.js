// Ask the camera's own VAPIX API for its basic device information.
// Any answer of the camera is a value, also an error status: check `status`.
const body = JSON.stringify({ apiVersion: "1.0", method: "getAllProperties" });
const [res, err] = vapix.post("/axis-cgi/basicdeviceinfo.cgi", body, "application/json");
if (err) {
  log.error("No answer: " + err.message);
} else if (res.status !== 200) {
  log.warn("The camera answered " + res.status);
} else {
  const info = JSON.parse(res.body).data.propertyList;
  log.info(info.ProdFullName, "serial", info.SerialNumber, "AXIS OS", info.Version);
}

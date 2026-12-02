// Read a parameter of the device. A call that can fail returns the value and the error together.
const [model, err] = param.get("root.Brand.ProdShortName");
if (err) {
  log.error(err.message);
} else {
  log.info("This camera is a " + model);
}

// Add a line to a file on the storage every five seconds. Runs until you press Stop.
// The file is example/log.txt in this app's folder on the storage: read it with
// storage.read(disk.id, "example/log.txt"), or take the SD card out.
const [disks, err] = storage.disks();
const disk = err ? null : disks.find((d) => d.available && d.writable);
if (!disk) {
  log.warn("No storage to write to");
} else {
  while (true) {
    const [model] = param.get("root.Brand.ProdShortName");
    const failed = storage.append(disk.id, "example/log.txt", new Date().toISOString() + " " + model + "\n");
    if (failed) {
      log.error(failed.message);
      break;
    }
    log.info("line added to example/log.txt on " + disk.id);
    sleep(5000);
  }
}

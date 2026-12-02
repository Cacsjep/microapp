// Write a text file to the first storage that can be written (SD card or network share),
// read it back and remove it. The files live in this app's own folder on the storage.
const [disks, err] = storage.disks();
if (err) throw new Error(err.message);
const disk = disks.find((d) => d.available && d.writable);
if (!disk) {
  log.warn("No storage to write to. Found:", disks);
} else {
  const name = "example/hello.txt";
  let failed = storage.write(disk.id, name, "written at " + new Date().toISOString() + "\n");
  if (!failed) failed = storage.append(disk.id, name, "and one more line\n");
  if (failed) {
    log.error(failed.message);
  } else {
    const [text] = storage.read(disk.id, name);
    log.info("Read back from " + disk.id + ":\n" + text);
    const [free] = storage.free(disk.id);
    log.info("Free space: " + Math.round(free / 1048576) + " MB");
    storage.remove(disk.id, name);
  }
}

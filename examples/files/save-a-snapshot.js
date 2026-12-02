// Take a snapshot with the camera's own VAPIX API and save it as data/snapshot.jpg among your
// files. Reload the file list in the editor to see it. A picture is bytes, not text: fetch it
// with vapix.getBytes and save it with files.writeBytes.
const [res, err] = vapix.getBytes("/axis-cgi/jpg/image.cgi?resolution=640x360");
if (err) {
  log.error("No answer: " + err.message);
} else if (res.status !== 200) {
  log.warn("The camera answered " + res.status);
} else {
  const failed = files.writeBytes("data/snapshot.jpg", res.bytes);
  if (failed) {
    log.error(failed.message);
  } else {
    log.info("Saved data/snapshot.jpg: " + res.bytes.length + " bytes, " + res.contentType);
  }
}

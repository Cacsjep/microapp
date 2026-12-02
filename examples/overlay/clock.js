// Draw a clock into the camera's video, updated every second. Runs until you press Stop.
// Open the live view of the camera to see it. The overlay is removed when the script ends.
// Position is a fraction of the picture (0,0 is top left); sizes are pixels of the stream.
const [id, err] = overlay.add(0.03, 0.05, 420, 90);
if (err) throw new Error(err.message);
while (true) {
  overlay.clear(id);
  overlay.rect(id, 0, 0, 420, 90, "#000000aa", 0);
  overlay.rect(id, 0, 0, 420, 90, "#ffcc33", 3);
  overlay.text(id, 16, 18, new Date().toLocaleTimeString(), 44, "#ffffff");
  const failed = overlay.show(id);
  if (failed) {
    log.error(failed.message);
    break;
  }
  sleep(1000);
}

// Record ten seconds of video to the SD card and say where to download it.
// The recording stays on the card: `remove(id)` from std/recordings deletes it.
import { start, stop, exportUrl } from "std/recordings";

// "SD_DISK" is the SD card, "NetworkShare" a network share. The stream settings are optional.
const [id, err] = start("SD_DISK", { resolution: "1280x720", fps: 15 });
if (err) {
  log.error("The recording did not start: " + err.message);
} else {
  log.info("Recording " + id + " ...");
  sleep(10000);
  const stopped = stop(id);
  if (stopped) log.error("The recording did not stop: " + stopped.message);
  else log.info("Done. Download it in the browser from https://<camera>" + exportUrl(id));
}

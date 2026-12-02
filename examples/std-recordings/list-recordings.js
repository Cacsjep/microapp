// List what the camera recorded to its SD card or network share in the last hour, newest first.
import { list, exportUrl } from "std/recordings";

const [items, err] = list({ from: new Date(Date.now() - 3600000), max: 10 });
if (err) {
  log.error("The recordings could not be listed: " + err.message);
} else if (!items.length) {
  log.info("Nothing was recorded in the last hour.");
} else {
  for (const r of items) {
    // Times are UTC texts; a recording that is still running has no stop time.
    const seconds = r.stop ? Math.round((new Date(r.stop).getTime() - new Date(r.start).getTime()) / 1000) + " s" : "still recording";
    log.info(r.start + "  " + seconds + "  on " + r.disk + "  (" + r.id + ")");
  }
  // The address a browser can download the newest one from, as an .mkv file.
  log.info("Download: " + exportUrl(items[0].id, { disk: items[0].disk }));
}

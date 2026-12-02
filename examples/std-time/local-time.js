// The camera's local time. Inside a script `new Date()` is always UTC, so `new Date().getHours()`
// is not the hour on the wall. std/time asks the camera for its time zone and does the sums.
import { now, format, until } from "std/time";

log.info("UTC, from Date: " + new Date().toISOString());

const [t, err] = now();
if (err) {
  log.error("The camera's time zone could not be read: " + err.message);
} else {
  log.info("Local time: " + format(t, "dddd, DD MMMM YYYY, HH:mm:ss") + " (" + t.zone + ", UTC" + format(t, "Z") + ")");
  if (t.hour < 6 || t.hour >= 22) log.info("It is night.");

  // How long until the next 18:30, local time? `sleep(ms)` would wait exactly that long.
  const [ms, err2] = until("18:30");
  if (!err2) log.info("The next 18:30 is in " + Math.round(ms / 60000) + " minutes.");
}

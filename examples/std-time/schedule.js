// Do something on a schedule, in the camera's local time. The script keeps running while a
// schedule is pending: press Stop to end it, or call the function that `every` returned.
import { every, format } from "std/time";

// Every full minute. Other schedules: "08:00", "weekdays 08:00", "mon,wed,fri 07:30",
// "every 15 minutes", "every 2 hours".
let count = 0;
const [cancel, err] = every("every minute", (t) => {
  count++;
  log.info("It is " + format(t, "HH:mm") + " on " + format(t, "dddd") + " (call " + count + ")");
  // After three calls the schedule is cancelled, and the script ends because nothing is pending.
  if (count === 3 && cancel) cancel();
});

if (err) {
  log.error("Nothing was scheduled: " + err.message);
} else {
  log.info("Waiting for the next full minute. Daylight saving changes are followed.");
}

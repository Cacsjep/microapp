// Count how often this script has run. The count is kept in the kv store, which stays between
// runs and restarts of the app. A key that is not there yet reads as null.
const [runs, err] = kv.get("example.runs");
if (err) {
  log.error(err.message);
} else {
  const count = (runs ? runs.count : 0) + 1;
  const failed = kv.set("example.runs", { count: count, last: new Date().toISOString() });
  if (failed) {
    log.error(failed.message);
  } else {
    log.info("This script has run " + count + " time(s)");
    if (runs) log.info("The run before this one was at " + runs.last);
  }
}

// An async function that throws without anyone awaiting it must end the run with its error.
// Run with: node scripts/camrun.mjs tests/unhandled.js   (expected: ERROR Error: nobody awaited this, line 4)
async function work() {
  throw new Error("nobody awaited this");
}
log.info("before");
work();
setTimeout(() => log.error("FAIL: the run went on after the rejection"), 500);

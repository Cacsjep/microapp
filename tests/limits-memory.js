// Allocates without end. The run must end with "memory-limit" (32 MB) and the host must keep running.
// Run with: node scripts/camrun.mjs tests/limits-memory.js   (expected last line: END memory-limit)
const hoard = [];
log.info("allocating until the limit");
while (true) {
  hoard.push(new Array(100000).fill("x".repeat(10) + hoard.length));
}

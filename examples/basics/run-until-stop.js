// A script may run for as long as you like. This one counts until you press Stop.
let seconds = 0;
while (true) {
  log.info("running for", seconds, "seconds");
  sleep(1000);
  seconds++;
}

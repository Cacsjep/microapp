// Do something every second, five times. A script runs until its last timer is done,
// or until you press Stop.
let count = 0;
const timer = setInterval(() => {
  count++;
  log.info("tick", count);
  if (count === 5) clearInterval(timer);
}, 1000);

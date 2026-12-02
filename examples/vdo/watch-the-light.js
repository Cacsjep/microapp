// Log how bright the picture is every two seconds. Runs until you press Stop.
// Cover the lens or switch the light off and watch the number fall.
// Brightness goes from 0 (black) to 255 (white), averaged over the whole picture.
let dark = null;
while (true) {
  const [frame, err] = vdo.frame(1);
  if (err) {
    log.error(err.message);
    break;
  }
  log.info("brightness " + frame.brightness + " at " + new Date(frame.time).toLocaleTimeString());

  // Say it once when it gets dark, and once when the light is back.
  const now = frame.brightness < 40;
  if (dark !== null && now !== dark) log.warn(now ? "It got dark" : "The light is back");
  dark = now;
  sleep(2000);
}

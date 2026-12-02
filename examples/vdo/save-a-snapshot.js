// Take a picture with the camera and save it in your files as "data/snapshot.jpg".
// When the script has finished, click the file in the file panel to look at it.
// A script never holds the picture itself: the camera saves it and tells what it saved.
const [channels, err] = vdo.channels();
if (err) throw new Error(err.message);

// Channel 1 is the whole view on most cameras. Its sizes are listed largest first.
const channel = channels[0];
log.info("Channel " + channel.id + " offers: " + channel.resolutions.map((r) => r.width + "x" + r.height).join(", "));

// Pick the largest size that is at most 1280 pixels wide, or the smallest there is.
const sizes = channel.resolutions;
const size = sizes.find((r) => r.width <= 1280) || sizes[sizes.length - 1];

const [pic, failed] = vdo.snapshot(channel.id, size.width, size.height, "data/snapshot.jpg");
if (failed) {
  log.error(failed.message);
} else {
  log.info("Saved " + pic.name + ": " + pic.width + " x " + pic.height + ", " + Math.round(pic.size / 1024) + " kB, taken " + new Date(pic.time).toLocaleTimeString());
}

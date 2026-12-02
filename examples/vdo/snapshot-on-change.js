// Save a snapshot when something in the picture changes. Runs until you press Stop.
// The picture is divided into 8 x 6 cells. Twice per second the brightness of every cell is
// compared with the time before: when a few cells differ clearly, something moved.
// At most one snapshot every ten seconds, in five files that are used in turn, so your files
// do not fill up. Width and height 0 let the camera choose the size of the picture.
const COLUMNS = 8;
const ROWS = 6;
const CLEARLY = 25;   // how much a cell must change, of 255
const CELLS = 2;      // how many cells must change

let before = null;
let count = 0;
let quietUntil = 0;
while (true) {
  const [cells, err] = vdo.grid(1, COLUMNS, ROWS);
  if (err) {
    log.error(err.message);
    break;
  }
  if (before) {
    const changed = cells.filter((value, i) => Math.abs(value - before[i]) >= CLEARLY).length;
    if (changed >= CELLS && Date.now() >= quietUntil) {
      const name = "data/change-" + (count % 5) + ".jpg";
      const [pic, failed] = vdo.snapshot(1, 0, 0, name);
      if (failed) log.error(failed.message);
      else log.info(changed + " cells changed, saved " + pic.name + " (" + Math.round(pic.size / 1024) + " kB)");
      count++;
      quietUntil = Date.now() + 10000;
    }
  }
  before = cells;
  sleep(500);
}

// A widget in the look of the services, and shapes over the whole picture, with the library "std/draw".
// It stays for 20 seconds. Open the live view to see it.
import { corner, frame, disc, tag, canvas, box, path, COLORS } from "std/draw";

// Everything is drawn in pixels of the stream you watch, so its size is needed.
const stream = { streamWidth: 1920, streamHeight: 1080, position: "top left" };

// A widget: one overlay in a corner, with the dark panel and the accent bar as its background.
const W = 360;
const H = 110;
const [panel, err] = overlay.add(...corner(stream, W, H), W, H);
if (err) throw new Error(err.message);
frame(panel, W, H);
disc(panel, 44, 55, 14, COLORS.good);
overlay.text(panel, 74, 20, "All good", 30, COLORS.text);
overlay.text(panel, 74, 64, "a widget made with std/draw", 16, COLORS.quiet);
overlay.show(panel);

// Over the whole picture: places are fractions of the picture, [0, 0] is the top left corner.
const [picture, canvasErr] = canvas(stream);
if (canvasErr) throw new Error(canvasErr.message);
box(picture, { left: 0.4, top: 0.45, right: 0.55, bottom: 0.7 }, "A box with a tag");
path(picture, [[0.15, 0.8], [0.85, 0.8]], COLORS.accent, "A line");
path(picture, [[0.65, 0.2], [0.9, 0.2], [0.9, 0.5], [0.65, 0.5]], COLORS.good, "An area");
tag(picture.id, 60, 1000, "A tag on its own", COLORS.bad);
overlay.show(picture.id);

sleep(20000);

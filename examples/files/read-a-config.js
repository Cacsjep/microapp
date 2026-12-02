// Keep settings in a file of your own: data/config.json in the file panel. The script makes the
// file on its first run; edit it in the editor and run again. A script can read every file of
// the panel, and write only inside the folder "data".
const path = "data/config.json";
let [text, err] = files.read(path);
if (err && err.code === 2) {
  // Code 2: the file does not exist yet. Start with these settings.
  text = JSON.stringify({ greeting: "Hello", times: 3 }, null, 2) + "\n";
  err = files.write(path, text);
  if (!err) log.info("Made " + path + ". Reload the file list to see it, change it and run again.");
}
if (err) {
  log.error(err.message);
} else {
  const config = JSON.parse(text);
  for (let i = 0; i < config.times; i++) log.info(config.greeting + " " + (i + 1));
}

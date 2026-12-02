// Read a group of parameters with one request and log them line by line.
const [res, err] = vapix.get("/axis-cgi/param.cgi?action=list&group=Brand");
if (err) {
  log.error(err.message);
} else {
  for (const line of res.body.trim().split("\n")) log.info(line);
}

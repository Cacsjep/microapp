// Read and write CSV (comma-separated text) with the library "std/csv".
import { parse, format } from "std/csv";

const text = `name,port,note
front door,80,"main entrance, north"
garage,8080,"says ""closed"""
`;

// With `header: true` every row is an object named by the first line. Reading can fail (a quote
// that is never closed, for example), so it returns the rows and the error together.
const [rows, err] = parse(text, { header: true });
if (err) {
  log.error(err.message);
} else {
  for (const row of rows) log.info(row.name + " listens on " + row.port + " (" + row.note + ")");

  // Change the table and write it again. Fields are quoted only where they need it.
  const table = rows.map((row) => ({ name: row.name, port: Number(row.port) + 1, note: row.note }));
  table.push({ name: "roof", port: 443, note: "" });
  log.info(format(table, { eol: "\n" }));
}

// Without `header` every row is an array; `delimiter` reads other separators.
const [lines] = parse("1;2;3\n4;5;6", { delimiter: ";" });
log.info(lines);

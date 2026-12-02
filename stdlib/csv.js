// std/csv: reads and writes comma-separated text (RFC 4180).
//
//   import { parse, format } from "std/csv";
//   const [rows, err] = parse("name,port\ncam,80\n", { header: true });
//   if (err) log.error(err.message);
//   else log.info(rows[0].name);                    // "cam"
//   log.info(format([{ name: "cam", port: 80 }]));  // "name,port\r\ncam,80"
//
// Reading follows the Go style: `[rows, err]`, and err is null or { code, message, line }.
// The codes: 1 the text is too long, 2 a quoted field is not closed, 3 text follows a closing
// quote, 4 a row has another number of fields than the header.

/**
 * Why a text could not be read.
 * @typedef {{ code: number, message: string, line: number }} CsvError
 */

/** The longest text `parse` reads, in characters (2 MB). */
export const MAX_LENGTH = 2 * 1024 * 1024;

/**
 * @param {unknown} value
 * @returns {string}
 */
function delimiterOf(value) {
  if (value === undefined) return ",";
  if (typeof value !== "string" || value.length !== 1 || value === '"' || value === "\n" || value === "\r") {
    throw new TypeError("delimiter must be one character, and not a quote or a line break");
  }
  return value;
}

/**
 * Reads CSV text into rows. Fields may be quoted, a quote inside a quoted field is doubled, and a
 * quoted field may hold line breaks and the delimiter. Lines end with CRLF or LF. Empty lines are
 * skipped, and so is a byte order mark at the start.
 *
 * @template {boolean} [H=false]
 * @param {string} text The CSV text, at most 2 MB.
 * @param {{ delimiter?: string, header?: H }} [options] `delimiter`: the character between fields
 *   (default ","). `header: true`: the first row names the fields and every other row becomes an
 *   object with those names; without it every row is an array of texts.
 * @returns {[H extends true ? Record<string, string>[] : string[][], null] | [null, CsvError]}
 *   The rows and null, or null and the error (with the line it is on).
 * @example
 * const [rows, err] = parse('id;note\n1;"said ""hi"""\n', { delimiter: ";", header: true });
 * if (!err) log.info(rows[0].note); // said "hi"
 */
export function parse(text, options) {
  if (typeof text !== "string") throw new TypeError("text must be text");
  if (options !== undefined && (typeof options !== "object" || options === null)) throw new TypeError("options must be an object");
  const delimiter = delimiterOf(options?.delimiter);
  /** @type {(code: number, line: number, what: string) => [null, CsvError]} */
  const fail = (code, line, what) => [null, { code, message: "line " + line + ": " + what, line }];
  if (text.length > MAX_LENGTH) return fail(1, 1, "the text is longer than " + MAX_LENGTH + " characters");

  /** @type {string[][]} */
  const rows = [];
  /** @type {number[]} The line each row starts on. */
  const lines = [];
  /** @type {string[]} */
  let row = [];
  const n = text.length;
  let line = 1;
  let rowLine = 1;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  // Where the next delimiter and the next line breaks are (n when there is none). Each is looked
  // up again only once the reading has passed it, so the text is searched once, not per field.
  /** @type {(what: string, from: number) => number} */
  const next = (what, from) => {
    const at = text.indexOf(what, from);
    return at < 0 ? n : at;
  };
  let nextDelimiter = -1;
  let nextLf = -1;
  let nextCr = -1;
  while (i < n) {
    // One field, from i.
    let field = "";
    let quoted = false;
    if (text[i] === '"') {
      quoted = true;
      const openedOn = line;
      let from = i + 1;
      for (;;) {
        const quote = text.indexOf('"', from);
        if (quote < 0) return fail(2, openedOn, "a quoted field is not closed");
        field += text.slice(from, quote);
        if (text[quote + 1] !== '"') {
          i = quote + 1;
          break;
        }
        field += '"';
        from = quote + 2;
      }
      for (let at = field.indexOf("\n"); at >= 0; at = field.indexOf("\n", at + 1)) line++;
      if (i < n && text[i] !== delimiter && text[i] !== "\n" && text[i] !== "\r") return fail(3, line, "text follows the closing quote of a field");
    } else {
      if (nextDelimiter < i) nextDelimiter = next(delimiter, i);
      if (nextLf < i) nextLf = next("\n", i);
      if (nextCr < i) nextCr = next("\r", i);
      const end = Math.min(nextDelimiter, nextLf, nextCr);
      field = text.slice(i, end);
      i = end;
    }
    row.push(field);
    if (text[i] === delimiter) {
      i++;
      if (i < n) continue;
      row.push(""); // the text ends right after a delimiter: one more, empty field
    }
    // The row ends here: at a line break or at the end of the text.
    if (text[i] === "\r" && text[i + 1] === "\n") i++;
    i++;
    if (row.length > 1 || quoted || row[0] !== "") {
      rows.push(row);
      lines.push(rowLine);
    }
    row = [];
    rowLine = ++line;
  }
  if (!options?.header) return /** @type {any} */ ([rows, null]);

  const names = rows.length ? rows[0] : [];
  /** @type {Record<string, string>[]} */
  const records = [];
  for (let r = 1; r < rows.length; r++) {
    if (rows[r].length !== names.length) return fail(4, lines[r], "the row has " + rows[r].length + " fields, the header has " + names.length);
    records.push(Object.fromEntries(names.map((name, k) => [name, rows[r][k]])));
  }
  return /** @type {any} */ ([records, null]);
}

/**
 * One value as the text of a field: null and undefined are empty, a Date is ISO 8601, any other
 * object is JSON.
 * @param {unknown} value
 * @returns {string}
 */
function fieldText(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? "" : value.toISOString();
  if (typeof value === "object") return JSON.stringify(value) ?? "";
  return String(value);
}

/**
 * Writes rows as CSV text. A field is quoted only when it holds the delimiter, a quote or a line
 * break. Rows that are objects get a header line with their keys (the keys of all rows, in the
 * order they first appear), and a key that a row lacks gives an empty field. Lines are joined with
 * CRLF and there is none after the last one.
 *
 * @param {ReadonlyArray<ReadonlyArray<unknown> | Record<string, unknown>>} rows Arrays of values, or objects.
 * @param {{ delimiter?: string, header?: boolean, columns?: string[], eol?: string }} [options]
 *   `delimiter`: the character between fields (default ","). `header: false`: no header line for
 *   objects. `columns`: which keys of the objects to write, in this order. `eol`: what ends a
 *   line (default "\r\n").
 * @returns {string} The CSV text.
 * @example
 * const text = format([{ name: "door", note: 'says "hi"' }, { name: "gate", note: "a,b" }]);
 * // name,note
 * // door,"says ""hi"""
 * // gate,"a,b"
 */
export function format(rows, options) {
  if (!Array.isArray(rows)) throw new TypeError("rows must be an array");
  if (options !== undefined && (typeof options !== "object" || options === null)) throw new TypeError("options must be an object");
  const delimiter = delimiterOf(options?.delimiter);
  const eol = options?.eol ?? "\r\n";
  if (typeof eol !== "string") throw new TypeError("eol must be text");
  if (options?.columns !== undefined && !Array.isArray(options.columns)) throw new TypeError("columns must be an array of keys");
  for (const row of rows) {
    if (typeof row !== "object" || row === null) throw new TypeError("every row must be an array or an object");
  }
  /** @param {ReadonlyArray<unknown>} values */
  const lineOf = (values) =>
    values
      .map((value) => {
        const field = fieldText(value);
        const quote = field.includes(delimiter) || field.includes('"') || field.includes("\n") || field.includes("\r");
        return quote ? '"' + field.replaceAll('"', '""') + '"' : field;
      })
      .join(delimiter);

  /** @type {string[]} The keys of the rows that are objects. */
  let columns = options?.columns ?? [];
  if (!options?.columns) {
    const seen = new Set();
    for (const row of rows) {
      if (!Array.isArray(row)) Object.keys(row).forEach((key) => seen.add(key));
    }
    columns = [...seen];
  }
  const out = [];
  if (options?.header !== false && rows.some((row) => !Array.isArray(row))) out.push(lineOf(columns));
  for (const row of rows) {
    if (Array.isArray(row)) out.push(lineOf(row));
    else out.push(lineOf(columns.map((key) => (Object.prototype.hasOwnProperty.call(row, key) ? /** @type {Record<string, unknown>} */ (row)[key] : ""))));
  }
  return out.join(eol);
}

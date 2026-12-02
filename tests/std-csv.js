// std/csv: parse and format.
// Run with: node scripts/camrun.mjs tests/std-csv.js
import { test, assert, summary } from "std/test";
import { parse, format, MAX_LENGTH } from "std/csv";

test("parse: plain rows, LF and CRLF, with and without a last line break", () => {
  const expected = [["a", "b", "c"], ["1", "2", "3"]];
  for (const text of ["a,b,c\n1,2,3", "a,b,c\n1,2,3\n", "a,b,c\r\n1,2,3\r\n", "a,b,c\r\n1,2,3", "a,b,c\r1,2,3\r"]) {
    const [rows, err] = parse(text);
    assert.noError(err);
    assert.equal(rows, expected, JSON.stringify(text));
  }
  assert.equal(parse(""), [[], null], "empty text");
  assert.equal(parse("\n\r\n"), [[], null], "only line breaks");
  assert.equal(parse("x"), [[["x"]], null]);
});
test("parse: empty fields and empty lines", () => {
  assert.equal(parse(",")[0], [["", ""]]);
  assert.equal(parse("a,,c\n,,\n")[0], [["a", "", "c"], ["", "", ""]]);
  assert.equal(parse("a,")[0], [["a", ""]], "a delimiter at the very end");
  assert.equal(parse("a,\n")[0], [["a", ""]]);
  assert.equal(parse("a\n\nb\n\n\n")[0], [["a"], ["b"]], "empty lines are skipped");
  assert.equal(parse('a\n""\nb')[0], [["a"], [""], ["b"]], "a quoted empty field is a row");
  assert.equal(parse(" a , b ")[0], [[" a ", " b "]], "spaces belong to the field");
});
test("parse: quoted fields (RFC 4180)", () => {
  assert.equal(parse('"a","b"')[0], [["a", "b"]]);
  assert.equal(parse('"a,b",c')[0], [["a,b", "c"]], "a delimiter inside quotes");
  assert.equal(parse('"say ""hi""",x')[0], [['say "hi"', "x"]], "doubled quotes");
  assert.equal(parse('""""')[0], [['"']]);
  assert.equal(parse('"",""')[0], [["", ""]]);
  assert.equal(parse('"line1\nline2",x\ny,z')[0], [["line1\nline2", "x"], ["y", "z"]], "a line break inside quotes");
  assert.equal(parse('"a\r\nb"\r\nc')[0], [["a\r\nb"], ["c"]], "CRLF inside quotes is kept");
  assert.equal(parse('a,"b"\n"c",d\n')[0], [["a", "b"], ["c", "d"]]);
  assert.equal(parse('a"b,c')[0], [['a"b', "c"]], "a quote inside an unquoted field is a plain character");
  assert.equal(parse('"x",')[0], [["x", ""]]);
});
test("parse: other delimiters", () => {
  assert.equal(parse("a;b;c\n1;2;3", { delimiter: ";" })[0], [["a", "b", "c"], ["1", "2", "3"]]);
  assert.equal(parse("a\tb\n1\t2", { delimiter: "\t" })[0], [["a", "b"], ["1", "2"]]);
  assert.equal(parse('"a;b";c,d', { delimiter: ";" })[0], [["a;b", "c,d"]]);
  assert.equal(parse("a|b", { delimiter: "|" })[0], [["a", "b"]]);
  for (const wrong of ["", ";;", '"', "\n", "\r", 5, null]) {
    assert.throws(() => parse("a", { delimiter: /** @type {any} */ (wrong) }), "delimiter " + JSON.stringify(wrong));
  }
});
test("parse: header gives objects", () => {
  const [rows, err] = parse('name,port,note\ncam,80,"front, door"\nnvr,443,\n', { header: true });
  assert.noError(err);
  assert.equal(rows, [
    { name: "cam", port: "80", note: "front, door" },
    { name: "nvr", port: "443", note: "" },
  ]);
  assert.equal(parse("a,b\n", { header: true }), [[], null], "only a header");
  assert.equal(parse("", { header: true }), [[], null], "nothing at all");
  assert.equal(parse("a;b\n1;2", { header: true, delimiter: ";" })[0], [{ a: "1", b: "2" }]);
  const [proto] = parse("__proto__,x\n1,2", { header: true });
  assert.equal(proto && Object.keys(proto[0]), ["__proto__", "x"], "any name is an own key");
  assert.equal(parse("a,b\n1,2", { header: false })[0], [["a", "b"], ["1", "2"]]);
});
test("parse: errors carry the line", () => {
  let [rows, err] = parse('a,b\n1,"open\n3,4\n');
  assert.equal(rows, null);
  assert.equal([err && err.code, err && err.line], [2, 2], "an unclosed quote, on the line where it opens");
  assert.ok(err && err.message.startsWith("line 2:"), "the message names the line");
  [rows, err] = parse('"never closed');
  assert.equal([rows, err && err.code, err && err.line], [null, 2, 1]);
  [rows, err] = parse('a\n"multi\nline",b\n"x');
  assert.equal([err && err.code, err && err.line], [2, 4], "lines inside quoted fields count");
  [rows, err] = parse('a,b\n"x"y,c');
  assert.equal([rows, err && err.code, err && err.line], [null, 3, 2], "text after a closing quote");
  const [few, fewErr] = parse("a,b\n1,2\n\n3\n", { header: true });
  assert.equal([few, fewErr && fewErr.code, fewErr && fewErr.line], [null, 4, 4], "a row with too few fields");
  const [, manyErr] = parse("a,b\n1,2,3", { header: true });
  assert.equal([manyErr && manyErr.code, manyErr && manyErr.line], [4, 2], "a row with too many fields");
});
test("parse: the 2 MB limit, a byte order mark, wrong arguments", () => {
  assert.equal(MAX_LENGTH, 2 * 1024 * 1024);
  const [rows, err] = parse("x".repeat(MAX_LENGTH + 1));
  assert.equal([rows, err && err.code], [null, 1]);
  const big = "0123456789,abcdefghij,\"quoted, field\"\n".repeat(20000);
  const t0 = performance.now();
  const [many, bigErr] = parse(big);
  assert.noError(bigErr);
  assert.equal([many && many.length, many && many[19999]], [20000, ["0123456789", "abcdefghij", "quoted, field"]]);
  log.info("      " + big.length + " characters, 20000 rows in " + Math.round(performance.now() - t0) + " ms");
  assert.equal(parse("\ufeffa,b")[0], [["a", "b"]], "a byte order mark is dropped");
  assert.throws(() => parse(/** @type {any} */ (5)), "a number is not text");
  assert.throws(() => parse(/** @type {any} */ (null)), "null is not text");
  assert.throws(() => parse("a", /** @type {any} */ ("x")), "options must be an object");
});

test("format: arrays, quoting only where needed", () => {
  assert.equal(format([["a", "b"], ["1", "2"]]), "a,b\r\n1,2");
  assert.equal(format([]), "");
  assert.equal(format([[]]), "");
  assert.equal(format([["a,b", 'say "hi"', "two\nlines", "cr\rhere", "plain", " spaces "]]), '"a,b","say ""hi""","two\nlines","cr\rhere",plain, spaces ');
  assert.equal(format([[1, 2.5, true, false, null, undefined, 10n]]), "1,2.5,true,false,,,10");
  assert.equal(format([[new Date(86400000), { a: 1 }, [1, 2]]]), '1970-01-02T00:00:00.000Z,"{""a"":1}","[1,2]"');
  assert.equal(format([["a;b", "c,d"]], { delimiter: ";" }), '"a;b";c,d');
  assert.equal(format([["a"], ["b"]], { eol: "\n" }), "a\nb");
});
test("format: objects get a header line", () => {
  const rows = [
    { name: "door", note: 'says "hi"' },
    { name: "gate", note: "a,b" },
  ];
  assert.equal(format(rows), 'name,note\r\ndoor,"says ""hi"""\r\ngate,"a,b"');
  assert.equal(format(rows, { header: false }), 'door,"says ""hi"""\r\ngate,"a,b"');
  assert.equal(format([{ a: 1 }, { b: 2 }, { a: 3, b: 4 }], { eol: "\n" }), "a,b\n1,\n,2\n3,4", "the keys of all rows; a missing one is empty");
  assert.equal(format([{ a: 1, b: 2, c: 3 }], { columns: ["c", "a"], eol: "\n" }), "c,a\n3,1", "chosen columns");
  assert.equal(format([{ "x,y": 1 }], { eol: "\n" }), '"x,y"\n1', "a header is quoted like any field");
  assert.equal(format([["id", "v"], { id: 1, v: 2 }], { header: false, columns: ["id", "v"], eol: "\n" }), "id,v\n1,2", "arrays and objects mixed");
});
test("format: wrong arguments throw", () => {
  assert.throws(() => format(/** @type {any} */ ("a,b")), "text is not rows");
  assert.throws(() => format(/** @type {any} */ ([1, 2])), "a row must be an array or an object");
  assert.throws(() => format(/** @type {any} */ ([null])), "null is no row");
  assert.throws(() => format([["a"]], { delimiter: "ab" }), "a long delimiter");
  assert.throws(() => format([["a"]], /** @type {any} */ ({ eol: 1 })), "eol must be text");
  assert.throws(() => format([{ a: 1 }], /** @type {any} */ ({ columns: "a" })), "columns must be an array");
});
test("format then parse gives the same table", () => {
  const table = [
    ["id", "text", "more"],
    ["1", "plain", ""],
    ["2", 'quote " inside', "comma, inside"],
    ["3", "line\nbreak", "cr\r\nlf"],
    ["4", " spaces ", "é€😀"],
    ["5", '"', ","],
  ];
  for (const delimiter of [",", ";", "\t"]) {
    const [back, err] = parse(format(table, { delimiter }), { delimiter });
    assert.noError(err);
    assert.equal(back, table, "delimiter " + JSON.stringify(delimiter));
  }
  const objects = [
    { id: "1", note: 'a "b"' },
    { id: "2", note: "x\ny" },
  ];
  assert.equal(parse(format(objects), { header: true }), [objects, null], "objects");
});

const result = summary();
log.info(result.failed ? "std-csv: FAILED" : "std-csv: all checks passed");

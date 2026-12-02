// Test of std/xml: the parser, its error positions and the helpers. Needs no package.
// Run: node scripts/camrun.mjs tests/std-xml.js
import { test, assert, summary } from "std/test";
import { parse, find, findAll, text } from "std/xml";

/**
 * Parses text that must be well formed.
 * @param {string} xml
 */
function good(xml) {
  const [root, err] = parse(xml);
  if (err) throw new Error("line " + err.line + ", column " + err.column + ": " + err.message);
  return root;
}

/**
 * Parses text that must be malformed, and checks where.
 * @param {string} xml
 * @param {number} line
 * @param {number} column
 */
function bad(xml, line, column) {
  const [root, err] = parse(xml);
  assert.equal(root, null, "no tree for " + xml);
  if (!err) throw new Error("expected an error for " + xml);
  assert.equal(err.code, 2, "code for " + xml);
  assert.equal([err.line, err.column], [line, column], "position for " + xml + " (" + err.message + ")");
}

test("an element with attributes, children and text", () => {
  const root = good('<list total="2" kind=\'short\'><item id="a">One</item><item id="b">Two</item></list>');
  assert.equal(root.name, "list");
  assert.equal(root.attributes.total, "2");
  assert.equal(root.attributes.kind, "short");
  assert.equal(root.children.length, 2);
  assert.equal(root.children[1], { name: "item", attributes: { id: "b" }, children: [], text: "Two" });
  assert.equal(root.text, "");
});

test("prolog, comments, processing instructions, a byte order mark", () => {
  const root = good('﻿<?xml version="1.0" encoding="utf-8"?>\n<!-- a <comment> -->\n<?pi some data?>\n<a><!-- inside --><b/><?pi x?></a>\n<!-- after -->\n');
  assert.equal(root.name, "a");
  assert.equal(root.children.length, 1);
  assert.equal(root.text, "");
});

test("self-closing tags and spaces inside tags", () => {
  const root = good('<a ><b/><c x = "1" /><d\n  y="2"\n></d ></a >');
  assert.equal(root.children.map((c) => c.name), ["b", "c", "d"]);
  assert.equal(root.children[1].attributes.x, "1");
  assert.equal(root.children[2].attributes.y, "2");
});

test("entities: the five named ones and numeric ones", () => {
  const root = good('<a t="&lt;&gt;&amp;&quot;&apos;&#65;&#x42;">&lt;b&gt; &amp;amp; &#8364; &#x1F600; &#x41;&#66;</a>');
  assert.equal(root.attributes.t, "<>&\"'AB");
  assert.equal(root.text, "<b> &amp; € \u{1F600} AB");
});

test("CDATA is text as it is", () => {
  const root = good("<a>one <![CDATA[<two> & ]]]]><![CDATA[>three]]> four</a>");
  assert.equal(root.text, "one <two> & ]]>three four");
  assert.equal(root.children.length, 0);
});

test("namespaces stay plain prefixed names", () => {
  const root = good('<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope" xmlns="urn:x"><soap:Body><tns:Answer xmlns:tns="urn:y" tns:id="7">ok</tns:Answer></soap:Body></soap:Envelope>');
  assert.equal(root.name, "soap:Envelope");
  assert.equal(root.attributes["xmlns:soap"], "http://www.w3.org/2003/05/soap-envelope");
  assert.equal(root.attributes.xmlns, "urn:x");
  const answer = find(root, "tns:Answer");
  assert.ok(answer, "found by its full name");
  assert.equal(find(root, "Answer"), answer, "found by its name without the prefix");
  assert.equal(find(root, "other:Answer"), null, "another prefix does not match");
  assert.equal(find(root, "swer"), null, "a part of a name does not match");
  assert.equal(answer && answer.attributes["tns:id"], "7");
});

test("a DOCTYPE is skipped and its entities stay unknown", () => {
  const root = good('<?xml version="1.0"?>\n<!DOCTYPE a [\n <!ENTITY x "boom">\n <!ELEMENT a (#PCDATA)>\n]>\n<a>ok</a>');
  assert.equal(root.text, "ok");
  assert.equal(good('<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0//EN" "http://www.w3.org/x>.dtd"><html/>').name, "html");
  bad('<!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]>\n<a>&x;</a>', 2, 4);
  // A quote, a bracket or a > inside a comment inside the DOCTYPE means nothing.
  assert.equal(good("<!DOCTYPE a [ <!-- it's --> ]><a/>").name, "a");
  assert.equal(good('<!DOCTYPE a [ <!-- ] > " --> <!ENTITY x "y"> ]><a/>').name, "a");
  bad("<!DOCTYPE a [ <!-- never closed ]><a/>", 1, 1);
});

test("white space: kept in text, line ends made \\n, attribute line breaks made spaces", () => {
  const root = good('<a x="1\n2\t3">\r\n  hi\r\n</a>');
  assert.equal(root.text, "\n  hi\n");
  assert.equal(root.attributes.x, "1 2 3");
  assert.equal(text(root), "hi");
});

test("names outside ASCII, and text outside ASCII", () => {
  const root = good('<größe einheit="µm">Zürich 日本</größe>');
  assert.equal(root.name, "größe");
  assert.equal(root.attributes.einheit, "µm");
  assert.equal(root.text, "Zürich 日本");
});

test("find, findAll and text", () => {
  const root = good("<a>x<b><c>1</c><d><c>2</c></d></b><c>3</c> y </a>");
  assert.equal(text(find(root, "c")), "1", "the first in document order");
  assert.equal(findAll(root, "c").map((c) => c.text), ["1", "2", "3"]);
  assert.equal(findAll(root, "a").length, 0, "the node itself is not a match");
  assert.equal(findAll(root, "nope"), []);
  assert.equal(find(root, "nope"), null);
  assert.equal(text(root), "x y 123", "own text first, then the children");
  assert.equal(text(find(root, "d")), "2");
  assert.equal(find(null, "c"), null);
  assert.equal(findAll(null, "c"), []);
  assert.equal(text(null), "");
});

test("an answer of the camera (virtual input)", () => {
  const root = good('<?xml version="1.0" encoding="utf-8"?>\n<VirtualInputResponse SchemaVersion="1.1" xmlns="http://www.axis.com/vapix/http_cgi/virtualinput1" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.axis.com/vapix/http_cgi/virtualinput1 http://www.axis.com/vapix/http_cgi/virtualinput1_0.xsd">\n\t<Success>\n\t\t<ActivateSuccess>\n\t\t\t<StateChanged>\n\t\t\t\ttrue\n\t\t\t</StateChanged>\n\t\t</ActivateSuccess>\n\t</Success>\n</VirtualInputResponse>\n');
  assert.equal(root.attributes.SchemaVersion, "1.1");
  assert.equal(text(find(root, "StateChanged")), "true");
});

test("malformed XML is an err with line and column", () => {
  bad("", 1, 1);
  bad("   \n  ", 2, 2);
  bad("just text", 1, 1);
  bad("<a>", 1, 1);
  bad("<a><b></a>", 1, 7);
  bad("<a></b>", 1, 4);
  bad("</a>", 1, 1);
  bad("<a/><b/>", 1, 5);
  bad("<a/>\ntext", 2, 1);
  bad("<a x=1/>", 1, 6);
  bad('<a x="1" x="2"/>', 1, 10);
  bad('<a x="1"y="2"/>', 1, 9);
  bad('<a x="1/>', 1, 6);
  bad('<a x/>', 1, 5);
  bad('<a x="a<b"/>', 1, 8);
  bad("<a>\n  <b>&nbsp;</b>\n</a>", 2, 6);
  bad("<a>fish & chips</a>", 1, 9);
  bad("<a>&#0;</a>", 1, 4);
  bad("<a>&#xD800;</a>", 1, 4);
  bad("<a>&#x110000;</a>", 1, 4);
  bad("<a><!-- never closed</a>", 1, 4);
  bad("<a><![CDATA[never closed</a>", 1, 4);
  bad("<?xml never closed", 1, 1);
  bad("<a><1b/></a>", 1, 5);
  bad("<a>\n<b>\n< c/></b></a>", 3, 2);
  bad("<a", 1, 1);
  bad("<a></a", 1, 7);
  bad("<a><!ELEMENT x></a>", 1, 4);
  bad("<a/><!DOCTYPE a>", 1, 5);
  bad("<![CDATA[x]]><a/>", 1, 1);
});

test("deep nesting does not overflow", () => {
  const depth = 20000;
  const root = good("<a>".repeat(depth) + "x" + "</a>".repeat(depth));
  assert.equal(text(root), "x");
  assert.equal(findAll(root, "a").length, depth - 1);
});

test("the input cap is 2 MB", () => {
  const item = '<item id="1">some text</item>';
  const fits = "<a>" + item.repeat(Math.floor((2 * 1024 * 1024 - 7) / item.length)) + "</a>";
  const [root, err] = parse(fits);
  assert.noError(err, "just under 2 MB");
  assert.ok(root && root.children.length > 70000, "all the items are there");
  const [none, tooLarge] = parse("<a>" + " ".repeat(2 * 1024 * 1024) + "</a>");
  assert.equal(none, null);
  assert.equal(tooLarge && tooLarge.code, 1);
});

test("a wrong argument type throws", () => {
  // @ts-expect-error
  assert.throws(() => parse(42), "parse(42)");
  // @ts-expect-error
  assert.throws(() => find(null, 42), "find(null, 42)");
});

if (summary().failed) throw new Error("std/xml test failed");

// std/xml: a small XML parser. It turns XML text into a tree of plain objects.
//
//   import { parse, find, findAll, text } from "std/xml";
//   const [root, err] = parse('<list total="2"><item id="a">One</item><item id="b">Two</item></list>');
//   if (err) {
//     log.error("line " + err.line + ", column " + err.column + ": " + err.message);
//   } else {
//     log.info(root.attributes.total);                           // "2"
//     for (const item of findAll(root, "item")) log.info(item.attributes.id, text(item));
//   }
//
// The shape of a node:
//
//   { name: "item", attributes: { id: "a" }, children: [], text: "One" }
//
//   name        The tag name as written. A namespace prefix stays part of the name: "soap:Body".
//   attributes  The attributes as an object of texts. "xmlns" declarations are ordinary attributes.
//   children    The child elements, in the order of the document.
//   text        The element's own text (and CDATA), as written, with entities decoded. The text of
//               child elements is not included: use the helper `text(node)` for all of it.
//
// What it handles: the <?xml ...?> prolog and other processing instructions (skipped), comments
// (skipped), CDATA sections, the five named entities (&lt; &gt; &amp; &quot; &apos;) and numeric
// ones (&#65; &#x41;), self-closing tags, a byte order mark. A <!DOCTYPE ...> is skipped and never
// processed: entities declared in it are unknown, and nothing is ever loaded from outside.
//
// Malformed XML is an err with the line and column, never a throw. The input may be 2 MB at most.

/** @typedef {{ code: number, message: string }} Err */

/**
 * Why `parse` failed. `code` 1: the text is larger than 2 MB. `code` 2: the XML is malformed, and
 * `line` and `column` (both starting at 1) say where.
 * @typedef {{ code: number, message: string, line: number, column: number }} ParseErr
 */

/**
 * One element of the tree.
 * @typedef {{ name: string, attributes: Record<string, string>, children: Node[], text: string }} Node
 */

/** The largest input, in characters. */
const MAX = 2 * 1024 * 1024;

const NAME = /[A-Za-z_:À-￿][-A-Za-z0-9_:.·-￿]*/y;
const SPACE = /[ \t\r\n]*/y;
const ENTITY = /&(?:#([0-9]+)|#x([0-9a-fA-F]+)|([A-Za-z][A-Za-z0-9]*));|&/g;
/** @type {Record<string, string>} */
const NAMED = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

/** What the parser throws inside; `parse` turns it into an err. */
class Malformed {
  /**
   * @param {string} message
   * @param {number} at Index in the text.
   */
  constructor(message, at) {
    this.message = message;
    this.at = at;
  }
}

/**
 * Replaces entities in a piece of text or an attribute value.
 * @param {string} raw
 * @param {number} at Index of `raw` in the whole text, for error positions.
 * @returns {string}
 */
function decode(raw, at) {
  if (raw.includes("\r")) raw = raw.replace(/\r\n?/g, "\n");
  if (!raw.includes("&")) return raw;
  return raw.replace(ENTITY, (all, dec, hex, name, offset) => {
    if (name !== undefined) {
      if (Object.prototype.hasOwnProperty.call(NAMED, name)) return NAMED[name];
      throw new Malformed("Unknown entity " + all, at + offset);
    }
    if (dec === undefined && hex === undefined) throw new Malformed("A single & must be written as &amp;", at + offset);
    const code = dec !== undefined ? parseInt(dec, 10) : parseInt(hex, 16);
    const allowed = code === 9 || code === 10 || code === 13 || (code >= 0x20 && code <= 0xd7ff) || (code >= 0xe000 && code <= 0xfffd) || (code >= 0x10000 && code <= 0x10ffff);
    if (!allowed) throw new Malformed("The character of " + all + " is not allowed in XML", at + offset);
    return String.fromCodePoint(code);
  });
}

/**
 * The tree behind `parse`. Throws Malformed.
 * @param {string} text
 * @returns {Node}
 */
function build(text) {
  const length = text.length;
  /** @type {Node | null} */
  let root = null;
  /** @type {Node[]} */
  const open = [];
  /** @type {number[]} Where each open element started. */
  const openAt = [];
  let pos = text.charCodeAt(0) === 0xfeff ? 1 : 0;

  /** @param {number} from */
  const skipSpace = (from) => {
    SPACE.lastIndex = from;
    SPACE.test(text);
    return SPACE.lastIndex;
  };
  /**
   * @param {number} from
   * @param {string} what
   */
  const readName = (from, what) => {
    NAME.lastIndex = from;
    const m = NAME.exec(text);
    if (!m) throw new Malformed("Expected " + what, from);
    return m[0];
  };
  /**
   * @param {string} end
   * @param {number} from
   * @param {string} what
   */
  const closing = (end, from, what) => {
    const at = text.indexOf(end, from);
    if (at < 0) throw new Malformed(what + " is not closed", pos);
    return at;
  };

  while (pos < length) {
    const lt = text.indexOf("<", pos);
    const stop = lt < 0 ? length : lt;
    if (stop > pos) {
      const raw = text.slice(pos, stop);
      if (open.length) open[open.length - 1].text += decode(raw, pos);
      else if (raw.trim() !== "") throw new Malformed(root ? "Text after the root element" : "Text before the root element", pos + raw.length - raw.trimStart().length);
    }
    if (lt < 0) break;
    pos = lt;
    const next = text.charCodeAt(pos + 1);

    if (next === 33 /* ! */) {
      if (text.startsWith("<!--", pos)) {
        pos = closing("-->", pos + 4, "The comment") + 3;
      } else if (text.startsWith("<![CDATA[", pos)) {
        if (!open.length) throw new Malformed("CDATA outside the root element", pos);
        const end = closing("]]>", pos + 9, "The CDATA section");
        open[open.length - 1].text += text.slice(pos + 9, end);
        pos = end + 3;
      } else if (text.startsWith("<!DOCTYPE", pos)) {
        if (root || open.length) throw new Malformed("A DOCTYPE must come before the root element", pos);
        // Skipped, never processed. It ends at the first ">" outside quotes, comments and [ ... ].
        let depth = 0;
        let quote = 0;
        let i = pos + 9;
        for (; i < length; i++) {
          const c = text.charCodeAt(i);
          if (quote) {
            if (c === quote) quote = 0;
          } else if (c === 60 && text.startsWith("<!--", i)) {
            // A comment may hold quotes and brackets that mean nothing.
            const end = text.indexOf("-->", i + 4);
            i = end < 0 ? length : end + 2;
          } else if (c === 34 || c === 39) quote = c;
          else if (c === 91) depth++;
          else if (c === 93) depth--;
          else if (c === 62 && depth <= 0) break;
        }
        if (i >= length) throw new Malformed("The DOCTYPE is not closed", pos);
        pos = i + 1;
      } else {
        throw new Malformed("Unknown markup", pos);
      }
    } else if (next === 63 /* ? */) {
      pos = closing("?>", pos + 2, "The processing instruction") + 2;
    } else if (next === 47 /* / */) {
      const name = readName(pos + 2, "a tag name");
      const top = open[open.length - 1];
      if (!top) throw new Malformed("</" + name + "> closes nothing", pos);
      if (top.name !== name) throw new Malformed("Expected </" + top.name + ">, found </" + name + ">", pos);
      const end = skipSpace(pos + 2 + name.length);
      if (text.charCodeAt(end) !== 62) throw new Malformed("Expected > at the end of </" + name, end);
      open.pop();
      openAt.pop();
      pos = end + 1;
    } else {
      const start = pos;
      const name = readName(pos + 1, "a tag name");
      if (!open.length && root) throw new Malformed("A second root element <" + name + ">", pos);
      /** @type {Node} */
      const node = { name, attributes: Object.create(null), children: [], text: "" };
      pos += 1 + name.length;
      let closed = false;
      for (;;) {
        const after = skipSpace(pos);
        const c = text.charCodeAt(after);
        if (c === 62 /* > */) {
          pos = after + 1;
          break;
        }
        if (c === 47 /* / */) {
          if (text.charCodeAt(after + 1) !== 62) throw new Malformed("Expected > after /", after + 1);
          closed = true;
          pos = after + 2;
          break;
        }
        if (after >= length) throw new Malformed("<" + name + " is not finished", start);
        if (after === pos) throw new Malformed("Expected a space, > or /> in <" + name, after);
        const key = readName(after, "an attribute name");
        let at = skipSpace(after + key.length);
        if (text.charCodeAt(at) !== 61 /* = */) throw new Malformed("Expected = after the attribute " + key, at);
        at = skipSpace(at + 1);
        const quote = text[at];
        if (quote !== '"' && quote !== "'") throw new Malformed("The value of " + key + " must be in quotes", at);
        const end = text.indexOf(quote, at + 1);
        if (end < 0) throw new Malformed("The value of " + key + " is not closed", at);
        const raw = text.slice(at + 1, end);
        const bad = raw.indexOf("<");
        if (bad >= 0) throw new Malformed("A < in an attribute value must be written as &lt;", at + 1 + bad);
        if (key in node.attributes) throw new Malformed("The attribute " + key + " is given twice", after);
        node.attributes[key] = decode(raw.replace(/[\t\r\n]/g, " "), at + 1);
        pos = end + 1;
      }
      if (open.length) open[open.length - 1].children.push(node);
      else root = node;
      if (!closed) {
        open.push(node);
        openAt.push(start);
      }
    }
  }
  if (open.length) throw new Malformed("<" + open[open.length - 1].name + "> is not closed", openAt[openAt.length - 1]);
  if (!root) throw new Malformed("There is no root element", Math.max(0, length - 1));
  return root;
}

/**
 * Parses XML text into a tree of nodes.
 * @param {string} text The XML, at most 2 MB.
 * @returns {[Node, null] | [null, ParseErr]} The root element, or why the text is not XML.
 * @example
 * const [root, err] = parse('<a x="1"><b>hi</b></a>');
 * if (!err) log.info(root.name, root.attributes.x, root.children[0].text);
 */
export function parse(text) {
  if (typeof text !== "string") throw new TypeError("text must be text");
  if (text.length > MAX) return [null, { code: 1, message: "The XML is larger than 2 MB", line: 0, column: 0 }];
  try {
    return [build(text), null];
  } catch (e) {
    if (!(e instanceof Malformed)) throw e;
    const before = text.slice(0, e.at);
    const line = before.split("\n").length;
    return [null, { code: 2, message: e.message, line, column: e.at - before.lastIndexOf("\n") }];
  }
}

/**
 * @param {string} name A node's name.
 * @param {string} wanted
 */
function matches(name, wanted) {
  return name === wanted || (name.endsWith(wanted) && name[name.length - wanted.length - 1] === ":" && !wanted.includes(":"));
}

/**
 * Finds the first element with a name inside a node, at any depth, in the order of the document.
 * A name without a prefix also matches a prefixed element: "Body" finds <soap:Body>.
 * @param {Node | null} node Where to look. The node itself is not a match. null gives null.
 * @param {string} name The tag name.
 * @returns {Node | null} The element, or null when there is none.
 * @example
 * const [root, err] = parse(res.body);
 * const code = find(root, "ErrorCode");
 * if (code) log.info(text(code));
 */
export function find(node, name) {
  if (typeof name !== "string") throw new TypeError("name must be text");
  if (!node) return null;
  const stack = node.children.slice().reverse();
  for (let n = stack.pop(); n; n = stack.pop()) {
    if (matches(n.name, name)) return n;
    for (let i = n.children.length - 1; i >= 0; i--) stack.push(n.children[i]);
  }
  return null;
}

/**
 * Finds every element with a name inside a node, at any depth, in the order of the document.
 * A name without a prefix also matches a prefixed element.
 * @param {Node | null} node Where to look. The node itself is not a match. null gives an empty list.
 * @param {string} name The tag name.
 * @returns {Node[]} The elements. Empty when there is none.
 * @example
 * const [root, err] = parse(res.body);
 * for (const rec of findAll(root, "recording")) log.info(rec.attributes.recordingid);
 */
export function findAll(node, name) {
  if (typeof name !== "string") throw new TypeError("name must be text");
  /** @type {Node[]} */
  const found = [];
  if (!node) return found;
  const stack = node.children.slice().reverse();
  for (let n = stack.pop(); n; n = stack.pop()) {
    if (matches(n.name, name)) found.push(n);
    for (let i = n.children.length - 1; i >= 0; i--) stack.push(n.children[i]);
  }
  return found;
}

/**
 * The text of a node and of everything inside it, with the white space at both ends removed.
 * An element's own text comes before the text of its children.
 * @param {Node | null} node The element. null gives "".
 * @returns {string}
 * @example
 * const [root, err] = parse("<a> hello <b>world</b></a>");
 * log.info(text(root)); // "hello world"
 */
export function text(node) {
  if (!node) return "";
  let all = "";
  const stack = [node];
  for (let n = stack.pop(); n; n = stack.pop()) {
    all += n.text;
    for (let i = n.children.length - 1; i >= 0; i--) stack.push(n.children[i]);
  }
  return all.trim();
}

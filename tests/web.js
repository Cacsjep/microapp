// The web-standard globals of the engine: TextEncoder, TextDecoder, atob, btoa, URL,
// URLSearchParams, crypto, structuredClone, queueMicrotask, performance, DOMException.
// Run with: node scripts/camrun.mjs tests/web.js
import { test, assert, summary } from "std/test";

/** @param {() => unknown} fn The name of what it throws, or "" when it does not throw. */
function thrown(fn) {
  try {
    fn();
  } catch (e) {
    return e instanceof Error ? e.name : "not an Error";
  }
  return "";
}
/** @param {ArrayBuffer | ArrayBufferView} b */
const list = (b) => Array.from(b instanceof ArrayBuffer ? new Uint8Array(b) : new Uint8Array(b.buffer, b.byteOffset, b.byteLength));
const bytes = (/** @type {number[]} */ ...b) => new Uint8Array(b);

test("the globals are there", () => {
  for (const name of ["TextEncoder", "TextDecoder", "URL", "URLSearchParams", "DOMException", "atob", "btoa", "structuredClone", "queueMicrotask"]) {
    assert.equal(typeof (/** @type {any} */ (globalThis)[name]), "function", name);
  }
  assert.equal(typeof crypto.getRandomValues, "function", "crypto.getRandomValues");
  assert.equal(typeof crypto.randomUUID, "function", "crypto.randomUUID");
  assert.equal(typeof performance.now, "function", "performance.now");
  assert.equal(typeof (/** @type {any} */ (globalThis).__host), "undefined", "no way to the host");
});

// ---- TextEncoder ----
test("TextEncoder: ASCII, 2, 3 and 4 byte characters", () => {
  const enc = new TextEncoder();
  assert.equal(enc.encoding, "utf-8");
  assert.equal(list(enc.encode("")), []);
  assert.equal(list(enc.encode()), []);
  assert.equal(list(enc.encode("hi")), [104, 105]);
  assert.equal(list(enc.encode("\xe9")), [0xc3, 0xa9]);
  assert.equal(list(enc.encode("\u07ff\u0800")), [0xdf, 0xbf, 0xe0, 0xa0, 0x80]);
  assert.equal(list(enc.encode("\u20ac")), [0xe2, 0x82, 0xac]);
  assert.equal(list(enc.encode("\uffff")), [0xef, 0xbf, 0xbf]);
  assert.equal(list(enc.encode("\ud83d\ude00")), [0xf0, 0x9f, 0x98, 0x80]);
  assert.equal(list(enc.encode("\u{10ffff}")), [0xf4, 0x8f, 0xbf, 0xbf]);
  assert.equal(list(enc.encode("a\0b")), [97, 0, 98]);
  assert.ok(enc.encode("x") instanceof Uint8Array, "a Uint8Array");
  assert.equal(enc.encode("abc").buffer.byteLength, 3, "the buffer is as long as the text");
});
test("TextEncoder: half a surrogate pair becomes U+FFFD", () => {
  const enc = new TextEncoder();
  assert.equal(list(enc.encode("\ud800")), [0xef, 0xbf, 0xbd]);
  assert.equal(list(enc.encode("\udc00a")), [0xef, 0xbf, 0xbd, 97]);
  assert.equal(list(enc.encode("a\ud83d")), [97, 0xef, 0xbf, 0xbd]);
  assert.equal(list(enc.encode("\ud83d\ud83d\ude00")), [0xef, 0xbf, 0xbd, 0xf0, 0x9f, 0x98, 0x80]);
});
test("TextEncoder: a 6 MB text fits into the run's memory", () => {
  const big = new TextEncoder().encode("a\xe9\u20ac\ud83d\ude00\ud800".repeat(512 * 1024)); // 3 million UTF-16 units
  assert.equal(big.length, (1 + 2 + 3 + 4 + 3) * 512 * 1024);
  assert.equal(big.buffer.byteLength, big.length, "the buffer is exactly as long as the bytes");
  assert.equal(list(big.subarray(big.length - 13)), [97, 0xc3, 0xa9, 0xe2, 0x82, 0xac, 0xf0, 0x9f, 0x98, 0x80, 0xef, 0xbf, 0xbd]);
});
test("TextEncoder: other values are turned into text; encodeInto", () => {
  const enc = new TextEncoder();
  assert.equal(list(enc.encode(/** @type {any} */ (12))), [49, 50]);
  assert.equal(list(enc.encode(/** @type {any} */ (null))), [110, 117, 108, 108]);
  const into = new Uint8Array(4);
  assert.equal(enc.encodeInto("a\u20acb", into), { read: 2, written: 4 });
  assert.equal(list(into), [97, 0xe2, 0x82, 0xac]);
  assert.equal(enc.encodeInto("\ud83d\ude00", new Uint8Array(3)), { read: 0, written: 0 }, "no half characters");
  assert.equal(enc.encodeInto("\ud83d\ude00!", new Uint8Array(8)), { read: 3, written: 5 });
  assert.equal(thrown(() => enc.encodeInto("a", /** @type {any} */ ([]))), "TypeError");
});

// ---- TextDecoder ----
test("TextDecoder: valid UTF-8 from every kind of buffer", () => {
  const dec = new TextDecoder();
  assert.equal(dec.encoding, "utf-8");
  assert.equal(dec.fatal, false);
  assert.equal(dec.ignoreBOM, false);
  assert.equal(dec.decode(), "");
  assert.equal(dec.decode(bytes()), "");
  assert.equal(dec.decode(bytes(104, 105)), "hi");
  assert.equal(dec.decode(bytes(0xc3, 0xa9, 0xe2, 0x82, 0xac, 0xf0, 0x9f, 0x98, 0x80)), "\xe9\u20ac\ud83d\ude00");
  assert.equal(dec.decode(bytes(0xf4, 0x8f, 0xbf, 0xbf)), "\u{10ffff}");
  assert.equal(dec.decode(bytes(97, 0, 98)), "a\0b");
  assert.equal(dec.decode(bytes(104, 105).buffer), "hi", "an ArrayBuffer");
  assert.equal(dec.decode(bytes(1, 2, 104, 105, 3).subarray(2, 4)), "hi", "a part of a buffer");
  assert.equal(dec.decode(new DataView(bytes(0, 104, 105).buffer, 1)), "hi", "a DataView");
  assert.equal(dec.decode(new Uint16Array([0x6968])), "hi", "the bytes of another typed array");
  assert.equal(thrown(() => dec.decode(/** @type {any} */ ("text"))), "TypeError");
  assert.equal(thrown(() => dec.decode(/** @type {any} */ ([104]))), "TypeError");
});
test("TextDecoder: a long text survives (chunks inside)", () => {
  const text = "x\xe9\u20ac\ud83d\ude00".repeat(5000);
  assert.equal(new TextDecoder().decode(new TextEncoder().encode(text)) === text, true);
});
test("TextDecoder: labels", () => {
  for (const label of ["utf-8", "utf8", "UTF-8", " Utf8 ", "unicode-1-1-utf-8"]) assert.equal(new TextDecoder(label).encoding, "utf-8", label);
  assert.equal(thrown(() => new TextDecoder("latin1")), "RangeError");
  assert.equal(thrown(() => new TextDecoder("utf-16le")), "RangeError");
});
test("TextDecoder: wrong bytes become U+FFFD, one per wrong sequence", () => {
  const dec = new TextDecoder();
  /** @type {[number[], string][]} */
  const cases = [
    [[0xff], "\ufffd"],
    [[0x80], "\ufffd"],
    [[0x61, 0xff, 0x62], "a\ufffdb"],
    [[0xc0, 0x80], "\ufffd\ufffd"], // overlong
    [[0xc1, 0xbf], "\ufffd\ufffd"],
    [[0xe0, 0x80, 0x80], "\ufffd\ufffd\ufffd"], // overlong
    [[0xed, 0xa0, 0x80], "\ufffd\ufffd\ufffd"], // a surrogate
    [[0xf4, 0x90, 0x80, 0x80], "\ufffd\ufffd\ufffd\ufffd"], // above U+10FFFF
    [[0xf5, 0x80], "\ufffd\ufffd"],
    [[0xe2, 0x82], "\ufffd"], // cut off
    [[0xf0, 0x9f, 0x98], "\ufffd"],
    [[0xe2, 0x82, 0x41], "\ufffdA"], // cut off, then a good byte that is kept
    [[0xf0, 0x9f, 0xe2, 0x82, 0xac], "\ufffd\u20ac"],
    [[0xc3], "\ufffd"],
    [[0xc3, 0xc3, 0xa9], "\ufffd\xe9"],
  ];
  for (const [input, expected] of cases) assert.equal(dec.decode(new Uint8Array(input)), expected, input.map((b) => b.toString(16)).join(" "));
});
test("TextDecoder: fatal throws a TypeError instead", () => {
  const dec = new TextDecoder("utf-8", { fatal: true });
  assert.equal(dec.fatal, true);
  assert.equal(dec.decode(bytes(0xc3, 0xa9)), "\xe9");
  for (const input of [[0xff], [0xc0, 0x80], [0xe2, 0x82], [0xed, 0xa0, 0x80], [0x61, 0x80]]) {
    assert.equal(thrown(() => dec.decode(new Uint8Array(input))), "TypeError", input.join(","));
  }
  assert.equal(dec.decode(bytes(104, 105)), "hi", "usable after an error");
});
test("TextDecoder: byte order mark", () => {
  const bom = [0xef, 0xbb, 0xbf];
  assert.equal(new TextDecoder().decode(bytes(...bom, 104, 105)), "hi", "dropped");
  assert.equal(new TextDecoder().decode(bytes(...bom)), "");
  assert.equal(new TextDecoder().decode(bytes(...bom, ...bom, 104)), "\ufeffh", "only the first one");
  assert.equal(new TextDecoder().decode(bytes(104, ...bom)), "h\ufeff", "only at the start");
  const keep = new TextDecoder("utf-8", { ignoreBOM: true });
  assert.equal(keep.ignoreBOM, true);
  assert.equal(keep.decode(bytes(...bom, 104, 105)), "\ufeffhi", "kept with ignoreBOM");
  const dec = new TextDecoder();
  assert.equal(dec.decode(bytes(...bom, 104)) + dec.decode(bytes(...bom, 105)), "hi", "every decode starts anew");
});
test("TextDecoder: stream keeps a cut-off character for the next call", () => {
  const all = [...new TextEncoder().encode("a\xe9\u20ac\ud83d\ude00z")];
  for (let cut = 0; cut <= all.length; cut++) {
    const dec = new TextDecoder();
    const text = dec.decode(new Uint8Array(all.slice(0, cut)), { stream: true }) + dec.decode(new Uint8Array(all.slice(cut)), { stream: true }) + dec.decode();
    assert.equal(text, "a\xe9\u20ac\ud83d\ude00z", "cut at " + cut);
  }
  const dec = new TextDecoder();
  assert.equal(dec.decode(bytes(0xe2, 0x82), { stream: true }), "", "nothing yet");
  assert.equal(dec.decode(), "\ufffd", "the end of the stream ends the cut-off character");
  assert.equal(dec.decode(bytes(0xef, 0xbb), { stream: true }) + dec.decode(bytes(0xbf, 104), { stream: true }) + dec.decode(), "h", "a BOM in two parts");
  assert.equal(dec.decode(bytes(104), { stream: true }) + dec.decode(bytes(0xef, 0xbb, 0xbf), { stream: true }) + dec.decode(), "h\ufeff", "no BOM in the middle");
  const fatal = new TextDecoder("utf-8", { fatal: true });
  assert.equal(fatal.decode(bytes(0xf0, 0x9f), { stream: true }), "");
  assert.equal(thrown(() => fatal.decode()), "TypeError", "cut off at the end, fatal");
});

// ---- atob, btoa ----
test("btoa: binary text to base64", () => {
  /** @type {[string, string][]} */
  const cases = [
    ["", ""],
    ["f", "Zg=="],
    ["fo", "Zm8="],
    ["foo", "Zm9v"],
    ["foob", "Zm9vYg=="],
    ["fooba", "Zm9vYmE="],
    ["foobar", "Zm9vYmFy"],
    ["\0", "AA=="],
    ["\xff\xfe\xfd", "//79"],
    ["\xfb\xff", "+/8="],
    ["\xe9", "6Q=="],
    ["user:secret", "dXNlcjpzZWNyZXQ="],
  ];
  for (const [input, expected] of cases) assert.equal(btoa(input), expected, JSON.stringify(input));
  assert.equal(btoa(/** @type {any} */ (12)), "MTI=", "a number is turned into text");
  assert.equal(btoa(/** @type {any} */ (null)), "bnVsbA==");
  let all = "";
  for (let i = 0; i < 256; i++) all += String.fromCharCode(i);
  assert.equal(atob(btoa(all)), all, "every byte value, there and back");
});
test("btoa: a character above 255 is an InvalidCharacterError", () => {
  for (const input of ["\u0100", "abc\u20ac", "\ud83d\ude00"]) {
    let error = null;
    try {
      btoa(input);
    } catch (e) {
      error = /** @type {any} */ (e);
    }
    assert.ok(error instanceof DOMException, "a DOMException");
    assert.equal(error.name, "InvalidCharacterError");
    assert.equal(error.code, 5);
  }
});
test("atob: base64 to binary text", () => {
  /** @type {[string, string][]} */
  const cases = [
    ["", ""],
    ["Zg==", "f"],
    ["Zg", "f"], // padding left out
    ["Zm8=", "fo"],
    ["Zm8", "fo"],
    ["Zm9v", "foo"],
    ["Zm9vYmFy", "foobar"],
    [" Zm9v\nYmFy\t\r\f", "foobar"], // ASCII white space is skipped
    ["Z m 9 v", "foo"],
    ["//79", "\xff\xfe\xfd"],
    ["+/8=", "\xfb\xff"],
    ["AA==", "\0"],
    ["Zh==", "f"], // bits that belong to no byte are dropped
    ["aGVsbG8=", "hello"],
  ];
  for (const [input, expected] of cases) assert.equal(atob(input), expected, JSON.stringify(input));
  assert.equal(atob(/** @type {any} */ (null)), "\x9e\xe9e", 'null is the text "null"');
});
test("atob: wrong base64 is an InvalidCharacterError", () => {
  for (const input of ["Z", "Zm9vY", "Zg=", "Zg===", "Zm9v=", "Z=g=", "=Zg=", "Zm9v*mFy", "-_8", "Zm9v\u00e9", "Zg==Zg==", "Z\u200bg=="]) {
    let error = null;
    try {
      atob(input);
    } catch (e) {
      error = /** @type {any} */ (e);
    }
    assert.ok(error instanceof DOMException, JSON.stringify(input) + " throws a DOMException");
    assert.equal(error.name, "InvalidCharacterError", JSON.stringify(input));
  }
});
test("DOMException", () => {
  const e = new DOMException("why", "DataCloneError");
  assert.ok(e instanceof Error, "is an Error");
  assert.equal([e.name, e.message, e.code], ["DataCloneError", "why", 25]);
  assert.equal(new DOMException().name, "Error");
  assert.equal(new DOMException("x").message, "x");
  assert.equal(new DOMException("x", "Whatever").code, 0);
});

// ---- URL ----
// The examples of the URL standard (https://url.spec.whatwg.org/, "URL writing" and "URL parsing"),
// without the ones for file: URLs and Punycode, which this engine does not cover.
// [input, base, expected href or null for a failure]
/** @type {[string, string | undefined, string | null][]} */
const SPEC = [
  ["https:example.org", undefined, "https://example.org/"],
  ["https://////example.com///", undefined, "https://example.com///"],
  ["https://example.com/././foo", undefined, "https://example.com/foo"],
  ["hello:world", "https://example.com/", "hello:world"],
  ["https:example.org", "https://example.com/", "https://example.com/example.org"],
  ["\\example\\..\\demo/.\\", "https://example.com/", "https://example.com/demo/"],
  ["example", "https://example.com/demo", "https://example.com/example"],
  ["https://user:password@example.org/", undefined, "https://user:password@example.org/"],
  ["https://example.org/foo bar", undefined, "https://example.org/foo%20bar"],
  ["https://EXAMPLE.com/../x", undefined, "https://example.com/x"],
  ["https://ex ample.org/", undefined, null],
  ["example", undefined, null],
  ["https://example.com:demo", undefined, null],
  ["http://[www.example.com]/", undefined, null],
  ["https://example.org//", undefined, "https://example.org//"],
  ["https://example.com/[]?[]#[]", undefined, "https://example.com/[]?[]#[]"],
  ["https://example/%?%#%", undefined, "https://example/%?%#%"],
  ["https://example/%25?%25#%25", undefined, "https://example/%25?%25#%25"],
  // The host examples of the standard, in a special and in another scheme.
  ["https://EXAMPLE.COM/", undefined, "https://example.com/"],
  ["sc://EXAMPLE.COM/", undefined, "sc://EXAMPLE.COM/"],
  ["https://example%2Ecom/", undefined, "https://example.com/"],
  ["sc://example%2Ecom/", undefined, "sc://example%2Ecom/"],
  ["sc://fa\xdf.example/", undefined, "sc://fa%C3%9F.example/"],
  ["https://0/", undefined, "https://0.0.0.0/"],
  ["sc://0/", undefined, "sc://0/"],
  ["https://%30/", undefined, "https://0.0.0.0/"],
  ["sc://%30/", undefined, "sc://%30/"],
  ["https://0x/", undefined, "https://0.0.0.0/"],
  ["sc://0x/", undefined, "sc://0x/"],
  ["https://0xffffffff/", undefined, "https://255.255.255.255/"],
  ["sc://0xffffffff/", undefined, "sc://0xffffffff/"],
  ["https://[0:0::1]/", undefined, "https://[::1]/"],
  ["sc://[0:0::1]/", undefined, "sc://[::1]/"],
  ["https://[0:0::1%5D/", undefined, null],
  ["sc://[0:0::1%5D/", undefined, null],
  ["https://[0:0::%31]/", undefined, null],
  ["sc://[0:0::%31]/", undefined, null],
  ["https://09/", undefined, null],
  ["sc://09/", undefined, "sc://09/"],
  ["https://example.255/", undefined, null],
  ["sc://example.255/", undefined, "sc://example.255/"],
  ["https://example^example/", undefined, null],
  ["sc://example^example/", undefined, null],
  // The examples of the URL class in the standard.
  ["https://example.org/\ud83d\udca9", undefined, "https://example.org/%F0%9F%92%A9"],
  ["/\ud83c\udf63\ud83c\udf7a", "https://example.org/", "https://example.org/%F0%9F%8D%A3%F0%9F%8D%BA"],
  ["https://example.org/?a=b ~", undefined, "https://example.org/?a=b%20~"],
];
test("URL: the examples of the URL standard", () => {
  for (const [input, base, expected] of SPEC) {
    const what = JSON.stringify(input) + (base ? " against " + base : "");
    let href = null;
    try {
      href = new URL(input, base).href;
    } catch (e) {
      assert.ok(e instanceof TypeError, what + " fails with a TypeError");
    }
    assert.equal(href, expected, what);
    assert.equal(URL.canParse(input, base), expected !== null, "canParse " + what);
  }
});
// RFC 3986, section 5.4: references against http://a/b/c/d;p?q (the standard resolves them the
// same way, except that "//g" gets its "/" path and "http:g" is relative for a special scheme).
/** @type {[string, string][]} */
const RELATIVE = [
  ["g:h", "g:h"],
  ["g", "http://a/b/c/g"],
  ["./g", "http://a/b/c/g"],
  ["g/", "http://a/b/c/g/"],
  ["/g", "http://a/g"],
  ["//g", "http://g/"],
  ["?y", "http://a/b/c/d;p?y"],
  ["g?y", "http://a/b/c/g?y"],
  ["#s", "http://a/b/c/d;p?q#s"],
  ["g#s", "http://a/b/c/g#s"],
  ["g?y#s", "http://a/b/c/g?y#s"],
  [";x", "http://a/b/c/;x"],
  ["g;x", "http://a/b/c/g;x"],
  ["g;x?y#s", "http://a/b/c/g;x?y#s"],
  ["", "http://a/b/c/d;p?q"],
  [".", "http://a/b/c/"],
  ["./", "http://a/b/c/"],
  ["..", "http://a/b/"],
  ["../", "http://a/b/"],
  ["../g", "http://a/b/g"],
  ["../..", "http://a/"],
  ["../../", "http://a/"],
  ["../../g", "http://a/g"],
  ["../../../g", "http://a/g"],
  ["../../../../g", "http://a/g"],
  ["/./g", "http://a/g"],
  ["/../g", "http://a/g"],
  ["g.", "http://a/b/c/g."],
  [".g", "http://a/b/c/.g"],
  ["g..", "http://a/b/c/g.."],
  ["..g", "http://a/b/c/..g"],
  ["./../g", "http://a/b/g"],
  ["./g/.", "http://a/b/c/g/"],
  ["g/./h", "http://a/b/c/g/h"],
  ["g/../h", "http://a/b/c/h"],
  ["g;x=1/./y", "http://a/b/c/g;x=1/y"],
  ["g;x=1/../y", "http://a/b/c/y"],
  ["g?y/./x", "http://a/b/c/g?y/./x"],
  ["g?y/../x", "http://a/b/c/g?y/../x"],
  ["g#s/./x", "http://a/b/c/g#s/./x"],
  ["g#s/../x", "http://a/b/c/g#s/../x"],
  ["http:g", "http://a/b/c/g"],
  ["%2e%2E/g", "http://a/b/g"],
  ["  g  ", "http://a/b/c/g"],
  ["\tg\n", "http://a/b/c/g"],
];
test("URL: relative references (RFC 3986 section 5.4)", () => {
  for (const [input, expected] of RELATIVE) assert.equal(new URL(input, "http://a/b/c/d;p?q").href, expected, JSON.stringify(input));
  assert.equal(new URL("x", new URL("http://h/a/b")).href, "http://h/a/x", "a URL object as the base");
  assert.equal(new URL("?q", "foo://h/a/b#f").href, "foo://h/a/b?q");
  assert.equal(new URL("#f", "mailto:someone@example.com").href, "mailto:someone@example.com#f", "only a fragment works on an opaque path");
  assert.equal(thrown(() => new URL("x", "mailto:someone@example.com")), "TypeError");
  assert.equal(thrown(() => new URL("x", "not a base")), "TypeError");
  assert.equal(thrown(() => new URL(/** @type {any} */ (undefined))), "TypeError");
});
/** @param {URL} u */
const parts = (u) => [u.protocol, u.username, u.password, u.host, u.hostname, u.port, u.pathname, u.search, u.hash, u.origin];
test("URL: the parts", () => {
  /** @type {[string, string[]][]} */
  const cases = [
    ["https://user:pa%20ss@Example.COM:8443/a/b.html?x=1&y=2#top", ["https:", "user", "pa%20ss", "example.com:8443", "example.com", "8443", "/a/b.html", "?x=1&y=2", "#top", "https://example.com:8443"]],
    ["http://example.com:80/", ["http:", "", "", "example.com", "example.com", "", "/", "", "", "http://example.com"]],
    ["https://example.com:443", ["https:", "", "", "example.com", "example.com", "", "/", "", "", "https://example.com"]],
    ["http://example.com:443/", ["http:", "", "", "example.com:443", "example.com", "443", "/", "", "", "http://example.com:443"]],
    ["ws://h:80/chat", ["ws:", "", "", "h", "h", "", "/chat", "", "", "ws://h"]],
    ["wss://h:443/chat?", ["wss:", "", "", "h", "h", "", "/chat", "", "", "wss://h"]],
    ["ftp://h:21/f#", ["ftp:", "", "", "h", "h", "", "/f", "", "", "ftp://h"]],
    ["HTTP://192.168.0.90/axis-cgi/param.cgi?action=list", ["http:", "", "", "192.168.0.90", "192.168.0.90", "", "/axis-cgi/param.cgi", "?action=list", "", "http://192.168.0.90"]],
    ["http://0x7f.1/", ["http:", "", "", "127.0.0.1", "127.0.0.1", "", "/", "", "", "http://127.0.0.1"]],
    ["http://[2001:DB8:0:0:0:0:0:1]:8080/x", ["http:", "", "", "[2001:db8::1]:8080", "[2001:db8::1]", "8080", "/x", "", "", "http://[2001:db8::1]:8080"]],
    ["http://[::ffff:192.168.0.1]/", ["http:", "", "", "[::ffff:c0a8:1]", "[::ffff:c0a8:1]", "", "/", "", "", "http://[::ffff:c0a8:1]"]],
    ["mailto:someone@example.com?subject=hi", ["mailto:", "", "", "", "", "", "someone@example.com", "?subject=hi", "", "null"]],
    ["data:text/plain,hello world#f", ["data:", "", "", "", "", "", "text/plain,hello world", "", "#f", "null"]],
    ["foo://host:99/p?q#f", ["foo:", "", "", "host:99", "host", "99", "/p", "?q", "#f", "null"]],
    ["urn:isbn:0451450523", ["urn:", "", "", "", "", "", "isbn:0451450523", "", "", "null"]],
    ["http://u@h/", ["http:", "u", "", "h", "h", "", "/", "", "", "http://h"]],
    ["http://:p@h/", ["http:", "", "p", "h", "h", "", "/", "", "", "http://h"]],
    ["http://a:b@c:d@h/", ["http:", "a", "b%40c%3Ad", "h", "h", "", "/", "", "", "http://h"]],
  ];
  for (const [input, expected] of cases) assert.equal(parts(new URL(input)), expected, input);
});
test("URL: percent-encoding of each part", () => {
  const u = new URL("http://u s\xe9r:p\"w@h/p a\"<>`{}^?q a\"<>'`#f a\"<>`");
  assert.equal(u.username, "u%20s%C3%A9r");
  assert.equal(u.password, "p%22w");
  assert.equal(u.pathname, "/p%20a%22%3C%3E%60%7B%7D%5E");
  assert.equal(u.search, "?q%20a%22%3C%3E%27`");
  assert.equal(u.hash, "#f%20a%22%3C%3E%60");
  assert.equal(new URL("foo://h/p?q'").search, "?q'", "the quote is only escaped for special schemes");
  assert.equal(new URL("constructor://H:80/a\\b").href, "constructor://H:80/a\\b", "a scheme named like an object property is not special");
  assert.equal(new URL("http://h/%7Ea/%zz/\u20ac").pathname, "/%7Ea/%zz/%E2%82%AC", "existing escapes stay as they are");
  assert.equal(new URL("http://h/a\tb\nc").pathname, "/abc", "tabs and line breaks are removed");
  assert.equal(new URL("  http://h/  ").href, "http://h/", "spaces around are removed");
  assert.equal(new URL("foo:a b\x01c").pathname, "a b%01c", "an opaque path keeps its spaces");
});
test("URL: hosts", () => {
  /** @type {[string, string | null][]} */
  const cases = [
    ["http://EXAMPLE.com.", "example.com."],
    ["http://ex%41mple.com", "example.com"],
    ["http://1.2.3", "1.2.0.3"],
    ["http://0300.0250.0.1", "192.168.0.1"],
    ["http://4294967295", "255.255.255.255"],
    ["http://4294967296", null],
    ["http://1.2.3.4.5", null],
    ["http://256.1.1.1", null],
    ["http://1.2.3.08", null],
    ["http://a.b.c.d.e", "a.b.c.d.e"],
    ["http://[::1]", "[::1]"],
    ["http://[1:2:3:4:5:6:7:8]", "[1:2:3:4:5:6:7:8]"],
    ["http://[1:0:0:2:0:0:0:3]", "[1:0:0:2::3]"],
    ["http://[0:0:1::]", "[0:0:1::]"],
    ["http://[::]", "[::]"],
    ["http://[1:2:3:4:5:6:1.2.3.4]", "[1:2:3:4:5:6:102:304]"],
    ["http://[::1", null],
    ["http://[1:2:3]", null],
    ["http://[g::1]", null],
    ["http://[1::2::3]", null],
    ["http://a b", null],
    ["http://a<b", null],
    ["http://a%2Fb", null],
    ["http://", null],
    ["http://:80", null],
    ["http://@", null],
    ["http://user@", null],
    ["foo://", ""],
    ["foo://a%20b", "a%20b"],
    ["foo://a b", null],
  ];
  for (const [input, expected] of cases) {
    const u = URL.parse(input);
    assert.equal(u ? u.hostname : null, expected, input);
  }
  for (const port of ["65536", "8a", "-1", "99999999999"]) assert.equal(URL.canParse("http://h:" + port), false, "port " + port);
  assert.equal(new URL("http://h:00080/").port, "", "zeros in front of the default port");
  assert.equal(new URL("http://h:065535/").port, "65535");
  assert.equal(new URL("http://h:/").host, "h", "an empty port");
});
test("URL: setters", () => {
  const u = new URL("http://example.com/a?x=1#h");
  u.protocol = "https";
  assert.equal(u.href, "https://example.com/a?x=1#h");
  u.protocol = "mailto";
  assert.equal(u.protocol, "https:", "a special scheme stays special");
  u.host = "other.org:8443";
  assert.equal([u.hostname, u.port], ["other.org", "8443"]);
  u.hostname = "third.net";
  assert.equal(u.host, "third.net:8443");
  u.hostname = "bad host";
  assert.equal(u.hostname, "third.net", "an invalid host changes nothing");
  u.port = "443";
  assert.equal([u.port, u.host], ["", "third.net"], "the default port is dropped");
  u.port = "81";
  assert.equal(u.port, "81");
  u.port = "x";
  assert.equal(u.port, "81", "an invalid port changes nothing");
  u.port = "";
  assert.equal(u.host, "third.net");
  u.username = "me";
  u.password = "p@ss word";
  assert.equal(u.href, "https://me:p%40ss%20word@third.net/a?x=1#h");
  u.username = "";
  u.password = "";
  u.pathname = "/x y/../z?#";
  assert.equal(u.pathname, "/z%3F%23", "the path is normalised and escaped");
  u.search = "a=b c";
  assert.equal(u.search, "?a=b%20c");
  u.search = "?k=v";
  assert.equal(u.search, "?k=v");
  u.hash = "frag ment";
  assert.equal(u.hash, "#frag%20ment");
  u.hash = "";
  u.search = "";
  assert.equal(u.href, "https://third.net/z%3F%23");
  u.href = "foo:bar";
  assert.equal([u.protocol, u.pathname, u.origin], ["foo:", "bar", "null"]);
  u.host = "x";
  u.pathname = "/y";
  assert.equal(u.href, "foo:bar", "an opaque path cannot get a host or a path");
  assert.equal(thrown(() => (u.href = "no url")), "TypeError");
  assert.equal(u.href, "foo:bar", "and the URL is unchanged");
});
test("URL: toString, toJSON, static methods", () => {
  const u = new URL("HTTP://Example.com");
  assert.equal(u.toString(), "http://example.com/");
  assert.equal(String(u), "http://example.com/");
  assert.equal(JSON.stringify({ u }), '{"u":"http://example.com/"}');
  assert.equal(u + "x", "http://example.com/x");
  assert.equal(Object.prototype.toString.call(u), "[object URL]");
  assert.equal(new URL(u).href, u.href, "a URL from a URL");
  assert.equal(URL.canParse("http://x"), true);
  assert.equal(URL.canParse("x"), false);
  assert.equal(URL.canParse("x", "http://h"), true);
  assert.equal(URL.parse("x"), null);
  const parsed = URL.parse("x", "http://h");
  assert.equal(parsed && parsed.href, "http://h/x");
});
test("URL: searchParams is live, both ways", () => {
  const u = new URL("https://example.org/?a=b ~");
  assert.equal(u.href, "https://example.org/?a=b%20~");
  u.searchParams.sort();
  assert.equal(u.href, "https://example.org/?a=b+%7E", "the example of the standard");
  const v = new URL("https://example.org/?q=\ud83c\udff3\ufe0f\u200d\ud83c\udf08&key=e1f7bc78");
  v.searchParams.sort();
  assert.equal(v.search, "?key=e1f7bc78&q=%F0%9F%8F%B3%EF%B8%8F%E2%80%8D%F0%9F%8C%88", "the example of the standard");
  const w = new URL("http://h/p?x=1&y=2#f");
  const params = w.searchParams;
  assert.equal(params === w.searchParams, true, "always the same object");
  params.append("z", "a b&c");
  assert.equal(w.href, "http://h/p?x=1&y=2&z=a+b%26c#f");
  params.delete("x");
  params.set("y", "\xe9");
  assert.equal(w.search, "?y=%C3%A9&z=a+b%26c");
  w.search = "?k=1&k=2";
  assert.equal(params.getAll("k"), ["1", "2"], "the URL changes the params");
  w.href = "http://other/?n=5";
  assert.equal(params.get("n"), "5");
  params.delete("n");
  assert.equal(w.href, "http://other/", "no pairs, no question mark");
  w.search = "";
  assert.equal(params.size, 0);
  const o = new URL("foo:opaque?b=2&a=1");
  o.searchParams.sort();
  assert.equal(o.href, "foo:opaque?a=1&b=2");
});
test("URL: 5,000 appends through searchParams are quick", () => {
  const u = new URL("http://h/p?first=1#f");
  const t0 = performance.now();
  for (let i = 0; i < 5000; i++) u.searchParams.append("k" + i, "v " + i);
  const took = performance.now() - t0;
  log.info("5,000 appends: " + Math.round(took) + " ms");
  assert.ok(took < 1000, "took " + Math.round(took) + " ms");
  assert.equal(u.searchParams.size, 5001);
  assert.ok(u.search.startsWith("?first=1&k0=v+0&k1=v+1&") && u.search.endsWith("&k4999=v+4999"), "search has every pair");
  assert.ok(u.href.endsWith("&k4999=v+4999#f"), "href has every pair");
  assert.equal(new URL("x", u).href, "http://h/x", "as a base");
  assert.equal(new URL("?y", u).href, "http://h/p?y");
  assert.equal(new URL("#g", u).search, u.search, "a relative reference takes the query of the base");
});

// ---- URLSearchParams ----
test("URLSearchParams: from text, an object, pairs, another one", () => {
  assert.equal(new URLSearchParams("a=1&b=2").toString(), "a=1&b=2");
  assert.equal(new URLSearchParams("?a=1&b=2").toString(), "a=1&b=2", "a leading ? is dropped");
  assert.equal(new URLSearchParams("??a=1").toString(), "%3Fa=1", "only one");
  assert.equal(new URLSearchParams().toString(), "");
  assert.equal(new URLSearchParams("").size, 0);
  assert.equal([...new URLSearchParams("a&b=&=c&&d=1=2&")], [["a", ""], ["b", ""], ["", "c"], ["d", "1=2"]]);
  assert.equal(new URLSearchParams({ key: "730d67", n: 5, on: true }).toString(), "key=730d67&n=5&on=true");
  assert.equal(new URLSearchParams([["a", "1"], ["a", "2"]]).toString(), "a=1&a=2");
  assert.equal(new URLSearchParams(new Map([["m", "1"]])).toString(), "m=1");
  const first = new URLSearchParams("x=1");
  const copy = new URLSearchParams(first);
  copy.append("y", "2");
  assert.equal([first.toString(), copy.toString()], ["x=1", "x=1&y=2"], "a copy, not the same list");
  assert.equal(thrown(() => new URLSearchParams(/** @type {any} */ ([["a"]]))), "TypeError", "a pair needs two items");
  assert.equal(thrown(() => new URLSearchParams(/** @type {any} */ ([["a", "b", "c"]]))), "TypeError");
});
test("URLSearchParams: form encoding (+ for a space, %XX as UTF-8)", () => {
  const p = new URLSearchParams("a=b+c&d=e%20f&g=%C3%A9&h=%zz&i=%E2%82&j=%41%2b");
  assert.equal(p.get("a"), "b c");
  assert.equal(p.get("d"), "e f");
  assert.equal(p.get("g"), "\xe9");
  assert.equal(p.get("h"), "%zz", "a wrong escape stays");
  assert.equal(p.get("i"), "\ufffd", "wrong UTF-8 becomes U+FFFD");
  assert.equal(p.get("j"), "A+");
  const q = new URLSearchParams();
  q.append("a", "b+c");
  assert.equal(String(q), "a=b%2Bc", "the example of the standard");
  q.set("a", " !\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~");
  assert.equal(q.toString(), "a=+%21%22%23%24%25%26%27%28%29*%2B%2C-.%2F%3A%3B%3C%3D%3E%3F%40%5B%5C%5D%5E_%60%7B%7C%7D%7E");
  q.set("a", "\xe9\u20ac\ud83d\ude00\n");
  assert.equal(q.toString(), "a=%C3%A9%E2%82%AC%F0%9F%98%80%0A");
  q.set("a", "\ud800");
  assert.equal(q.toString(), "a=%EF%BF%BD", "half a surrogate pair");
  assert.equal(new URLSearchParams(q.toString()).get("a"), "\ufffd");
  const round = " &=+%\xe9\0#?/";
  assert.equal(new URLSearchParams(new URLSearchParams({ [round]: round }).toString()).get(round), round, "there and back");
});
test("URLSearchParams: append, delete, get, getAll, has, set, size", () => {
  const p = new URLSearchParams("a=1&b=2&a=3");
  assert.equal(p.size, 3);
  assert.equal(p.get("a"), "1");
  assert.equal(p.get("nope"), null);
  assert.equal(p.getAll("a"), ["1", "3"]);
  assert.equal(p.getAll("nope"), []);
  assert.equal([p.has("a"), p.has("nope"), p.has("a", "3"), p.has("a", "2")], [true, false, true, false]);
  p.append("a", "4");
  p.append("n", /** @type {any} */ (7));
  assert.equal(p.toString(), "a=1&b=2&a=3&a=4&n=7");
  p.set("a", "9");
  assert.equal(p.toString(), "a=9&b=2&n=7", "set keeps the first place and removes the rest");
  p.set("new", "x");
  assert.equal(p.get("new"), "x");
  p.append("b", "5");
  p.delete("b", "2");
  assert.equal(p.getAll("b"), ["5"], "delete with a value");
  p.delete("b");
  p.delete("nope");
  assert.equal(p.toString(), "a=9&n=7&new=x");
  assert.equal(p.size, 3);
});
test("URLSearchParams: sort, forEach, keys, values, entries, iteration", () => {
  const p = new URLSearchParams("c=4&a=2&b=3&a=1");
  p.sort();
  assert.equal(p.toString(), "a=2&a=1&b=3&c=4", "the example of the standard: same names keep their order");
  assert.equal([...p.keys()], ["a", "a", "b", "c"]);
  assert.equal([...p.values()], ["2", "1", "3", "4"]);
  assert.equal([...p.entries()], [["a", "2"], ["a", "1"], ["b", "3"], ["c", "4"]]);
  assert.equal([...p], [...p.entries()]);
  /** @type {string[]} */
  const seen = [];
  p.forEach((value, name, all) => seen.push(name + value + (all === p)));
  assert.equal(seen, ["a2true", "a1true", "b3true", "c4true"]);
  assert.equal(Object.fromEntries(p), { a: "1", b: "3", c: "4" });
  const s = new URLSearchParams("\uffff=1&\ud83d\ude00=2&z=3");
  s.sort();
  assert.equal([...s.keys()], ["z", "\ud83d\ude00", "\uffff"], "sorted by UTF-16 code units");
  assert.equal(Object.prototype.toString.call(p), "[object URLSearchParams]");
  assert.equal(thrown(() => p.forEach(/** @type {any} */ (1))), "TypeError");
});

// ---- crypto ----
test("crypto.getRandomValues fills integer typed arrays", () => {
  const a = new Uint8Array(64);
  assert.equal(crypto.getRandomValues(a) === a, true, "returns the same array");
  assert.ok(new Set(a).size > 16, "64 bytes are not all alike");
  const b = crypto.getRandomValues(new Uint8Array(64));
  assert.ok(a.join() !== b.join(), "two calls differ");
  for (const Type of [Int8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array, BigInt64Array, BigUint64Array]) {
    const t = crypto.getRandomValues(new Type(32));
    assert.ok(new Set(/** @type {any} */ (t)).size > 4, Type.name + " is filled");
  }
  const big = crypto.getRandomValues(new Uint8Array(65536));
  let ones = 0;
  /** @type {number[]} */
  const count = new Array(256).fill(0);
  for (const v of big) {
    count[v]++;
    for (let bit = 0; bit < 8; bit++) ones += (v >> bit) & 1;
  }
  assert.ok(Math.abs(ones - 262144) < 3000, "about half of 524288 bits are set: " + ones);
  assert.ok(Math.min(...count) > 150 && Math.max(...count) < 370, "every byte value turns up about 256 times: " + Math.min(...count) + " to " + Math.max(...count));
  const part = new Uint8Array(8);
  crypto.getRandomValues(part.subarray(2, 4));
  assert.equal([part[0], part[1], part[4], part[5], part[6], part[7]], [0, 0, 0, 0, 0, 0], "only the given part of a buffer is filled");
  assert.equal(crypto.getRandomValues(new Uint8Array(0)).length, 0);
});
test("crypto.getRandomValues: wrong arguments", () => {
  const name = (/** @type {() => unknown} */ fn) => thrown(fn);
  assert.equal(name(() => crypto.getRandomValues(new Uint8Array(65537))), "QuotaExceededError");
  assert.equal(name(() => crypto.getRandomValues(/** @type {any} */ (new Float64Array(2)))), "TypeMismatchError");
  assert.equal(name(() => crypto.getRandomValues(/** @type {any} */ (new Float32Array(2)))), "TypeMismatchError");
  assert.equal(name(() => crypto.getRandomValues(/** @type {any} */ (new DataView(new ArrayBuffer(4))))), "TypeMismatchError");
  assert.equal(name(() => crypto.getRandomValues(/** @type {any} */ ([1, 2]))), "TypeMismatchError");
  assert.equal(name(() => crypto.getRandomValues(/** @type {any} */ (new ArrayBuffer(4)))), "TypeMismatchError");
});
test("crypto.randomUUID gives version 4 UUIDs", () => {
  const seen = new Set();
  for (let i = 0; i < 500; i++) {
    const id = crypto.randomUUID();
    assert.ok(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id), "format of " + id);
    seen.add(id);
  }
  assert.equal(seen.size, 500, "no two alike");
  log.info("      for example " + crypto.randomUUID());
});

// ---- structuredClone ----
test("structuredClone: plain values, objects and arrays", () => {
  for (const v of [1, "x", true, null, undefined, 10n, NaN]) assert.ok(Object.is(structuredClone(v), v), String(v));
  assert.ok(Object.is(structuredClone(-0), -0), "-0");
  const original = { a: 1, list: [1, [2, { deep: "x" }]], n: null, u: undefined };
  const copy = structuredClone(original);
  assert.equal(copy, original);
  assert.ok(copy !== original && copy.list !== original.list && copy.list[1] !== original.list[1], "nothing is shared");
  assert.ok("u" in copy, "undefined values are kept");
  const sparse = [1, , 3];
  const sparseCopy = structuredClone(sparse);
  assert.equal([sparseCopy.length, 1 in sparseCopy], [3, false], "holes stay holes");
  class Point {
    constructor() {
      this.x = 1;
    }
    get double() {
      return 2;
    }
  }
  const point = structuredClone(new Point());
  assert.equal([Object.getPrototypeOf(point) === Object.prototype, point.x, "double" in point], [true, 1, false], "an instance becomes a plain object");
  assert.equal(Object.keys(structuredClone({ [Symbol("s")]: 1, k: 2 })), ["k"], "symbol keys are left out");
});
test("structuredClone: Date, RegExp, Map, Set, wrappers", () => {
  const date = structuredClone(new Date(86400000));
  assert.ok(date instanceof Date && date.getTime() === 86400000, "Date");
  assert.ok(Number.isNaN(structuredClone(new Date(NaN)).getTime()), "invalid Date");
  const re = /a(b)+/gi;
  re.lastIndex = 3;
  const reCopy = structuredClone(re);
  assert.equal([reCopy instanceof RegExp, reCopy.source, reCopy.flags, reCopy.lastIndex], [true, "a(b)+", "gi", 0], "RegExp, lastIndex back to 0");
  const key = { k: 1 };
  const map = structuredClone(new Map(/** @type {[any, any][]} */ ([["a", [1]], [key, new Set([1, "x"])]])));
  assert.ok(map instanceof Map && map.size === 2, "Map");
  assert.equal(map.get("a"), [1]);
  const objectKey = [...map.keys()][1];
  assert.ok(objectKey !== key && objectKey.k === 1, "object keys are cloned");
  assert.equal([...map.get(objectKey)], [1, "x"], "a Set inside a Map");
  const set = structuredClone(new Set([[1], "s"]));
  assert.equal([set instanceof Set, set.size, set.has("s")], [true, 2, true]);
  const wrapped = structuredClone([new Number(5), new String("s"), new Boolean(false)]);
  assert.equal(wrapped.map((w) => typeof w + ":" + w.valueOf()), ["object:5", "object:s", "object:false"]);
});
test("structuredClone: ArrayBuffer and typed arrays", () => {
  const buffer = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]).buffer;
  const bufferCopy = structuredClone(buffer);
  assert.ok(bufferCopy instanceof ArrayBuffer && bufferCopy !== buffer, "ArrayBuffer");
  assert.equal(list(bufferCopy), [1, 2, 3, 4, 5, 6, 7, 8]);
  const view = new Uint8Array(buffer, 2, 4);
  const viewCopy = structuredClone(view);
  assert.equal([viewCopy instanceof Uint8Array, viewCopy.byteOffset, viewCopy.length, viewCopy.buffer.byteLength], [true, 2, 4, 8], "a view keeps its place");
  viewCopy[0] = 99;
  assert.equal(view[0], 3, "the bytes are not shared");
  const [u8, f64, dv, same] = structuredClone([view, new Float64Array(buffer), new DataView(buffer, 1, 3), buffer]);
  assert.ok(u8.buffer === same && f64.buffer === same && dv.buffer === same, "views of one buffer share one clone");
  assert.equal([f64 instanceof Float64Array, dv instanceof DataView, dv.byteOffset, dv.byteLength], [true, true, 1, 3]);
  assert.equal(Array.from(structuredClone(new Int16Array([1, -2, 3]))), [1, -2, 3]);
  assert.equal(Array.from(structuredClone(new BigInt64Array([1n, -2n]))), [1n, -2n]);
});
test("structuredClone: Error objects", () => {
  const original = new TypeError("wrong", { cause: { deep: [1] } });
  const copy = structuredClone(original);
  assert.ok(copy instanceof TypeError && copy !== original, "a TypeError");
  assert.equal([copy.name, copy.message, typeof copy.stack], ["TypeError", "wrong", "string"]);
  assert.equal(copy.stack, original.stack, "the stack is copied");
  assert.equal(copy.cause, { deep: [1] });
  assert.ok(/** @type {any} */ (copy.cause) !== original.cause, "the cause is cloned too");
  assert.ok(structuredClone(new RangeError("r")) instanceof RangeError, "RangeError");
  class Custom extends Error {
    /** @param {string} m */
    constructor(m) {
      super(m);
      this.name = "Custom";
      this.extra = 1;
    }
  }
  const custom = structuredClone(new Custom("c"));
  assert.equal([custom instanceof Error, custom.name, custom.message, "extra" in custom], [true, "Error", "c", false], "an own error class becomes a plain Error");
  const odd = structuredClone(Object.assign(new Error("o"), { name: "constructor" }));
  assert.equal([odd instanceof Error, odd.name, odd.message], [true, "Error", "o"], "any other name becomes Error");
});
test("structuredClone: cycles and shared references are kept", () => {
  /** @type {any} */
  const a = { name: "a" };
  a.self = a;
  a.list = [a, { back: a }];
  const copy = structuredClone(a);
  assert.ok(copy !== a && copy.self === copy && copy.list[0] === copy && copy.list[1].back === copy, "an object that holds itself");
  const shared = { n: 1 };
  const two = structuredClone({ x: shared, y: shared });
  assert.ok(two.x === two.y && two.x !== shared, "one object in two places stays one object");
  /** @type {Map<any, any>} */
  const map = new Map();
  map.set("me", map);
  const mapCopy = structuredClone(map);
  assert.ok(mapCopy.get("me") === mapCopy, "a Map that holds itself");
  /** @type {Set<any>} */
  const set = new Set();
  set.add(set);
  const setCopy = structuredClone(set);
  assert.ok(setCopy.has(setCopy) && !setCopy.has(set), "a Set that holds itself");
});
test("structuredClone: what cannot be cloned is a DataCloneError", () => {
  const cases = [() => 1, Symbol("x"), { f() {} }, [1, Symbol.iterator], new Map([[1, () => 1]]), new Set([() => 1]), new WeakMap(), new WeakSet(), Promise.resolve(1), { deep: { deeper: [log.info] } }];
  for (const value of cases) {
    let error = null;
    try {
      structuredClone(value);
    } catch (e) {
      error = /** @type {any} */ (e);
    }
    assert.ok(error instanceof DOMException, "a DOMException");
    assert.equal([error.name, error.code], ["DataCloneError", 25]);
  }
  assert.equal(thrown(() => /** @type {any} */ (structuredClone)()), "TypeError", "no argument");
  assert.equal(thrown(() => /** @type {any} */ (structuredClone)(new ArrayBuffer(1), { transfer: [new ArrayBuffer(1)] })), "DataCloneError", "transfer is not supported");
  assert.equal(/** @type {any} */ (structuredClone)({ a: 1 }, { transfer: [] }), { a: 1 }, "an empty transfer list is fine");
});

// ---- queueMicrotask, performance ----
/** @type {string[]} */
const order = [];
setTimeout(() => order.push("timer"), 0);
queueMicrotask(() => order.push("microtask 1"));
Promise.resolve().then(() => order.push("promise"));
queueMicrotask(() => order.push("microtask 2"));
order.push("code");
const t0 = performance.now();
await new Promise((resolve) => setTimeout(resolve, 50));
const waited = performance.now() - t0;
test("queueMicrotask runs after the code, in order, before timers", () => {
  assert.equal(order, ["code", "microtask 1", "promise", "microtask 2", "timer"]);
  assert.equal(thrown(() => queueMicrotask(/** @type {any} */ (1))), "TypeError");
});
test("performance.now is a steady clock in milliseconds", () => {
  assert.ok(waited >= 45 && waited < 500, "a 50 ms timer took " + waited.toFixed(2) + " ms");
  assert.ok(t0 >= 0 && t0 < 60000, "it starts near the start of the run: " + t0.toFixed(2));
  let last = performance.now();
  for (let i = 0; i < 1000; i++) {
    const now = performance.now();
    assert.ok(now >= last, "never goes back");
    last = now;
  }
});

const result = summary();
log.info(result.failed ? "web: FAILED" : "web: all checks passed");

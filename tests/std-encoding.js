// std/encoding: hex, base64, base64url, utf8, sha256, sha1, hmacSha256.
// Run with: node scripts/camrun.mjs tests/std-encoding.js
import { test, assert, summary } from "std/test";
import { hex, base64, base64url, utf8, sha256, sha1, hmacSha256 } from "std/encoding";

const bytes = (/** @type {number[]} */ ...b) => new Uint8Array(b);
/** @param {Uint8Array | null} b */
const list = (b) => (b ? Array.from(b) : null);
/** @param {number} value @param {number} count */
const filled = (value, count) => new Uint8Array(count).fill(value);

test("hex.encode", () => {
  assert.equal(hex.encode(bytes()), "");
  assert.equal(hex.encode(bytes(0, 1, 15, 16, 171, 255)), "00010f10abff");
  assert.equal(hex.encode(new Uint8Array(300).map((_, i) => i)).length, 600);
  assert.equal(hex.encode(new Uint8Array([1, 2, 3, 4]).subarray(1, 3)), "0203", "a part of a buffer");
  assert.throws(() => hex.encode(/** @type {any} */ ("abc")), "text is not bytes");
  assert.throws(() => hex.encode(/** @type {any} */ ([1, 2])), "an array is not a Uint8Array");
});
test("hex.decode", () => {
  let [b, err] = hex.decode("00010f10ABff");
  assert.noError(err);
  assert.equal(list(b), [0, 1, 15, 16, 171, 255]);
  assert.ok(b instanceof Uint8Array, "a Uint8Array");
  [b, err] = hex.decode("");
  assert.equal([list(b), err], [[], null]);
  [b, err] = hex.decode("abc");
  assert.equal([b, err && err.code], [null, 2], "an odd number of characters");
  [b, err] = hex.decode("zz");
  assert.equal([b, err && err.code], [null, 1], "not a hex digit");
  assert.ok(err && err.message.includes("position 0"), "the message says where");
  for (const wrong of ["0x10", "12 34", "1g", "éé", "-1"]) assert.isError(hex.decode(wrong)[1], JSON.stringify(wrong));
  assert.throws(() => hex.decode(/** @type {any} */ (1234)), "a number is not text");
  const all = new Uint8Array(256).map((_, i) => i);
  assert.equal(list(hex.decode(hex.encode(all))[0]), list(all), "every byte value, there and back");
});

// RFC 4648, section 10.
/** @type {[string, string][]} */
const RFC4648 = [
  ["", ""],
  ["f", "Zg=="],
  ["fo", "Zm8="],
  ["foo", "Zm9v"],
  ["foob", "Zm9vYg=="],
  ["fooba", "Zm9vYmE="],
  ["foobar", "Zm9vYmFy"],
];
test("base64: the test vectors of RFC 4648", () => {
  for (const [text, encoded] of RFC4648) {
    assert.equal(base64.encode(utf8.encode(text)), encoded, JSON.stringify(text));
    const [b, err] = base64.decode(encoded);
    assert.noError(err, encoded);
    assert.equal(b && utf8.decode(b), text, encoded);
    assert.equal(base64url.encode(utf8.encode(text)), encoded.replace(/=+$/, ""), "base64url of " + JSON.stringify(text));
  }
});
test("base64.encode and decode", () => {
  assert.equal(base64.encode(bytes(0xfb, 0xff, 0xfe)), "+//+");
  assert.equal(base64.encode(bytes(0xff)), "/w==");
  assert.equal(base64.encode(bytes(0, 0, 0)), "AAAA");
  assert.equal(list(base64.decode("+//+")[0]), [0xfb, 0xff, 0xfe]);
  assert.equal(list(base64.decode("/w")[0]), [0xff], "the padding may be left out");
  assert.equal(list(base64.decode("Zm9v\r\nYmFy\n")[0]), [102, 111, 111, 98, 97, 114], "line breaks are skipped");
  assert.equal(list(base64.decode(" Z g = = ")[0]), [102], "spaces too");
  assert.equal(list(base64.decode("Zh==")[0]), [102], "bits that belong to no byte are dropped");
  const all = new Uint8Array(1000).map((_, i) => (i * 7) & 255);
  for (let n = 0; n < 20; n++) {
    const part = all.subarray(n, 2 * n + 1);
    assert.equal(list(base64.decode(base64.encode(part))[0]), list(part), "there and back, " + part.length + " bytes");
    assert.equal(list(base64url.decode(base64url.encode(part))[0]), list(part), "URL-safe there and back, " + part.length + " bytes");
  }
  assert.equal(list(base64.decode(base64.encode(all))[0]), list(all));
  assert.throws(() => base64.encode(/** @type {any} */ ("text")), "text is not bytes");
  assert.throws(() => base64.decode(/** @type {any} */ (bytes(1))), "bytes are not text");
});
test("base64.decode: errors", () => {
  /** @type {[string, number][]} */
  const cases = [
    ["Z", 2],
    ["Zm9vY", 2],
    ["Zg=", 2], // padded to a wrong length
    ["Zm9v=", 2],
    ["Zm9v*mFy", 1],
    ["-_8", 1], // the URL-safe alphabet
    ["Zg==Zg==", 1], // padding in the middle
    ["Z=g=", 1],
    ["Zg===", 2],
    ["Zm9vé", 1],
  ];
  for (const [text, code] of cases) {
    const [b, err] = base64.decode(text);
    assert.equal([b, err && err.code], [null, code], JSON.stringify(text));
    assert.ok(err && typeof err.message === "string" && err.message.length > 0, "a message");
  }
});
test("base64url", () => {
  assert.equal(base64url.encode(bytes(0xfb, 0xff, 0xfe)), "-__-");
  assert.equal(base64url.encode(bytes(0xfb, 0xff)), "-_8", "no padding");
  assert.equal(list(base64url.decode("-_8")[0]), [0xfb, 0xff]);
  assert.equal(list(base64url.decode("-_8=")[0]), [0xfb, 0xff], "padding is accepted");
  assert.equal(base64url.decode("+/8")[1]?.code, 1, "the other alphabet is refused");
  assert.equal(base64url.decode("a")[1]?.code, 2);
  // The header of a JSON Web Token.
  const [header, err] = base64url.decode("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9");
  assert.noError(err);
  assert.equal(JSON.parse(utf8.decode(/** @type {Uint8Array} */ (header))), { alg: "HS256", typ: "JWT" });
});
test("utf8", () => {
  assert.equal(list(utf8.encode("")), []);
  assert.equal(list(utf8.encode("hi")), [104, 105]);
  assert.equal(list(utf8.encode("\xe9€😀")), [0xc3, 0xa9, 0xe2, 0x82, 0xac, 0xf0, 0x9f, 0x98, 0x80]);
  assert.equal(list(utf8.encode("\ud800")), [0xef, 0xbf, 0xbd], "half a surrogate pair");
  assert.equal(utf8.decode(bytes()), "");
  assert.equal(utf8.decode(bytes(0xc3, 0xa9, 0xe2, 0x82, 0xac, 0xf0, 0x9f, 0x98, 0x80)), "\xe9€😀");
  assert.equal(utf8.decode(bytes(0x61, 0xff, 0xe2, 0x82, 0x62)), "a\ufffd\ufffdb", "wrong bytes become U+FFFD");
  assert.equal(utf8.decode(bytes(0xef, 0xbb, 0xbf, 0x61)), "a", "a byte order mark is dropped");
  const text = "The quick brown fox \xe9€😀 ".repeat(200);
  assert.equal(utf8.decode(utf8.encode(text)) === text, true, "there and back");
  assert.throws(() => utf8.encode(/** @type {any} */ (5)), "a number is not text");
  assert.throws(() => utf8.decode(/** @type {any} */ ("text")), "text is not bytes");
});

// FIPS 180-4 examples (NIST), and one million times "a".
const NIST448 = "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq";
const NIST896 = "abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu";
test("sha256: the standard test vectors", () => {
  assert.equal(sha256(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  assert.equal(sha256("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.equal(sha256(NIST448), "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
  assert.equal(sha256(NIST896), "cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1");
  assert.equal(sha256(bytes(0x61, 0x62, 0x63)), sha256("abc"), "bytes and text give the same hash");
  assert.equal(sha256("The quick brown fox jumps over the lazy dog"), "d7a8fbb307d7809469ca9abcb0082e4f8d5651e46d3cdb762d02d0bf37c9e592");
  assert.equal(sha256("\xe9"), sha256(bytes(0xc3, 0xa9)), "text is hashed as UTF-8");
  // Around the block size of 64 bytes, where the padding changes shape.
  assert.equal(sha256("a".repeat(55)), "9f4390f8d30c2dd92ec9f095b65e2b9ae9b0a925a5258e241c9f1e910f734318");
  assert.equal(sha256("a".repeat(56)), "b35439a4ac6f0948b6d6f9e3c6af0f5f590ce20f1bde7090ef7970686ec6738a");
  assert.equal(sha256("a".repeat(64)), "ffe054fe7ae0cb6dc65c3af9b61d5209f439851db43d0ba5997337df154668eb");
  assert.throws(() => sha256(/** @type {any} */ (5)), "a number cannot be hashed");
  assert.throws(() => sha256(/** @type {any} */ ([1, 2])), "nor an array");
});
test("sha1: the standard test vectors", () => {
  assert.equal(sha1(""), "da39a3ee5e6b4b0d3255bfef95601890afd80709");
  assert.equal(sha1("abc"), "a9993e364706816aba3e25717850c26c9cd0d89d");
  assert.equal(sha1(NIST448), "84983e441c3bd26ebaae4aa1f95129e5e54670f1");
  assert.equal(sha1(NIST896), "a49b2446a02c645bf419f995b67091253a04a259");
  assert.equal(sha1(bytes(0x61, 0x62, 0x63)), sha1("abc"));
  assert.equal(sha1("The quick brown fox jumps over the lazy dog"), "2fd4e1c67a2d28fced849ee1bb76e7391b93eb12");
  // The key of a WebSocket handshake (RFC 6455, section 1.3).
  const [digest] = hex.decode(sha1("dGhlIHNhbXBsZSBub25jZQ==258EAFA5-E914-47DA-95CA-C5AB0DC85B11"));
  assert.equal(base64.encode(/** @type {Uint8Array} */ (digest)), "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
  assert.throws(() => sha1(/** @type {any} */ (null)), "null cannot be hashed");
});
// The NIST vector of one million times "a" takes about 25 seconds on a camera (the hashes are plain
// JavaScript), so the usual run hashes a tenth of it. Set MILLION to true for the real one.
const MILLION = false;
test("sha256 and sha1 of a long input (" + (MILLION ? "one million" : "100000") + " times a)", () => {
  const long = filled(0x61, MILLION ? 1000000 : 100000);
  const t0 = performance.now();
  assert.equal(sha256(long), MILLION ? "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0" : "6d1cf22d7cc09b085dfc25ee1a1f3ae0265804c607bc2074ad253bcc82fd81ee");
  const t1 = performance.now();
  assert.equal(sha1(long), MILLION ? "34aa973cd4c4daa4f61eeb2bdbad27316534016f" : "c4d4b30851182fc4eb8675494d42fd7f17e29c93");
  log.info("      " + long.length + " bytes: sha256 in " + Math.round(t1 - t0) + " ms, sha1 in " + Math.round(performance.now() - t1) + " ms");
});
test("hmacSha256: the test cases of RFC 4231", () => {
  assert.equal(hmacSha256(filled(0x0b, 20), "Hi There"), "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7");
  assert.equal(hmacSha256("Jefe", "what do ya want for nothing?"), "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
  assert.equal(hmacSha256(filled(0xaa, 20), filled(0xdd, 50)), "773ea91e36800e46854db8ebd09181a72959098b3ef8c122d9635514ced565fe");
  assert.equal(hmacSha256(new Uint8Array(25).map((_, i) => i + 1), filled(0xcd, 50)), "82558a389a443c0ea4cc819899f2083a85f0faa3e578f8077a2e3ff46729665b");
  assert.equal(hmacSha256(filled(0xaa, 131), "Test Using Larger Than Block-Size Key - Hash Key First"), "60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54");
  assert.equal(
    hmacSha256(filled(0xaa, 131), "This is a test using a larger than block-size key and a larger than block-size data. The key needs to be hashed before being used by the HMAC algorithm."),
    "9b09ffa71b942fcb27635fbcd5b0e944bfdc63644f0713938a7f51535c3a35e2",
  );
  assert.equal(hmacSha256("key", "The quick brown fox jumps over the lazy dog"), "f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8");
  assert.equal(hmacSha256("", ""), "b613679a0814d9ec772f95d778c35fc5ff1697c493715653c6c712144292c5ad");
  assert.equal(hmacSha256(filled(0x6b, 64), "x"), hmacSha256("k".repeat(64), "x"), "a key of exactly one block");
  assert.throws(() => hmacSha256(/** @type {any} */ (1), "x"), "a number is no key");
  assert.throws(() => hmacSha256("k", /** @type {any} */ (undefined)), "data is needed");
});

const result = summary();
log.info(result.failed ? "std-encoding: FAILED" : "std-encoding: all checks passed");

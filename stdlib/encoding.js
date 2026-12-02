// std/encoding: bytes as text and back (hex, base64, UTF-8), and the hashes SHA-256, SHA-1 and
// HMAC-SHA-256. Bytes are a Uint8Array.
//
//   import { hex, base64, base64url, utf8, sha256, sha1, hmacSha256 } from "std/encoding";
//   log.info(base64.encode(utf8.encode("hello")));    // aGVsbG8=
//   const [bytes, err] = hex.decode("48656c6c6f");
//   if (!err) log.info(utf8.decode(bytes));            // Hello
//   log.info(sha256("abc"));                           // ba7816bf...
//
// Decoding text that someone else wrote can fail, so it follows the Go style: `[bytes, err]`, and
// err is null or { code, message }. The codes: 1 a character that does not belong there, 2 a
// length that cannot be right.

/**
 * Why a text could not be decoded.
 * @typedef {{ code: number, message: string }} Err
 */

/**
 * @param {unknown} value
 * @param {string} what
 * @returns {Uint8Array}
 */
function bytesArg(value, what) {
  if (!(value instanceof Uint8Array)) throw new TypeError(what + " must be a Uint8Array");
  return value;
}

/**
 * @param {unknown} value
 * @param {string} what
 * @returns {string}
 */
function textArg(value, what) {
  if (typeof value !== "string") throw new TypeError(what + " must be text");
  return value;
}

/**
 * @param {number} code
 * @param {string} message
 * @returns {[null, Err]}
 */
const fail = (code, message) => [null, { code, message }];

const HEX = "0123456789abcdef";

/** Bytes as hexadecimal text, two characters per byte. */
export const hex = {
  /**
   * Writes bytes as lowercase hexadecimal text.
   * @param {Uint8Array} bytes The bytes.
   * @returns {string} Two characters per byte.
   * @example
   * hex.encode(new Uint8Array([1, 171, 255])); // "01abff"
   */
  encode(bytes) {
    bytesArg(bytes, "bytes");
    let out = "";
    for (let i = 0; i < bytes.length; i++) out += HEX[bytes[i] >> 4] + HEX[bytes[i] & 15];
    return out;
  },
  /**
   * Reads hexadecimal text (upper or lower case) into bytes.
   * @param {string} text Two characters per byte, nothing else.
   * @returns {[Uint8Array, null] | [null, Err]} The bytes and null, or null and the error.
   * @example
   * const [bytes, err] = hex.decode("01ABff");
   * if (!err) log.info(bytes.length); // 3
   */
  decode(text) {
    textArg(text, "text");
    if (text.length % 2) return fail(2, "hex text needs an even number of characters, this has " + text.length);
    const bad = /[^0-9a-fA-F]/.exec(text);
    if (bad) return fail(1, "not a hex digit at position " + bad.index + ": " + JSON.stringify(bad[0]));
    const out = new Uint8Array(text.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(text.slice(2 * i, 2 * i + 2), 16);
    return [out, null];
  },
};

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/**
 * @param {Uint8Array} bytes
 * @param {string} alphabet The 64 characters.
 * @param {boolean} pad Fill the last group with "=".
 */
function base64Encode(bytes, alphabet, pad) {
  bytesArg(bytes, "bytes");
  const n = bytes.length;
  let out = "";
  for (let i = 0; i < n; i += 3) {
    const a = bytes[i];
    const b = i + 1 < n ? bytes[i + 1] : 0;
    const c = i + 2 < n ? bytes[i + 2] : 0;
    out += alphabet[a >> 2] + alphabet[((a & 3) << 4) | (b >> 4)];
    if (i + 1 < n) out += alphabet[((b & 15) << 2) | (c >> 6)];
    else if (pad) out += "=";
    if (i + 2 < n) out += alphabet[c & 63];
    else if (pad) out += "=";
  }
  return out;
}

/**
 * @param {string} text
 * @param {RegExp} foreign Matches a character outside the alphabet.
 * @param {string} name
 * @returns {[Uint8Array, null] | [null, Err]}
 */
function base64Decode(text, foreign, name) {
  // Line breaks and spaces are allowed, as in mail and PEM files; so is leaving out the padding.
  let s = textArg(text, "text").replace(/[\t\n\f\r ]+/g, "");
  const padding = /={1,2}$/.exec(s);
  if (padding) {
    if (s.length % 4) return fail(2, name + " text with padding must have a length that is a multiple of 4");
    s = s.slice(0, padding.index);
  }
  const bad = foreign.exec(s);
  if (bad) return fail(1, "not a " + name + " character: " + JSON.stringify(bad[0]));
  if (s.length % 4 === 1) return fail(2, name + " text cannot have " + s.length + " characters");
  const out = new Uint8Array(Math.floor((s.length * 3) / 4));
  let bits = 0;
  let have = 0;
  let o = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    // A-Z are 0 to 25, a-z 26 to 51, 0-9 52 to 61, then "+" or "-", then "/" or "_".
    const value = c >= 97 ? c - 71 : c >= 65 && c <= 90 ? c - 65 : c >= 48 && c <= 57 ? c + 4 : c === 43 || c === 45 ? 62 : 63;
    bits = ((bits << 6) | value) & 0xffff;
    have += 6;
    if (have >= 8) {
      have -= 8;
      out[o++] = (bits >> have) & 255;
    }
  }
  return [out, null];
}

/** Bytes as base64 text (RFC 4648, the alphabet with "+" and "/", padded with "="). */
export const base64 = {
  /**
   * Writes bytes as base64 text.
   * @param {Uint8Array} bytes The bytes.
   * @returns {string} The text, padded with "=" to a multiple of 4 characters.
   * @example
   * base64.encode(utf8.encode("hi")); // "aGk="
   */
  encode(bytes) {
    return base64Encode(bytes, B64 + "+/", true);
  },
  /**
   * Reads base64 text into bytes. Spaces and line breaks are skipped; the padding may be left out.
   * @param {string} text The base64 text.
   * @returns {[Uint8Array, null] | [null, Err]} The bytes and null, or null and the error.
   * @example
   * const [bytes, err] = base64.decode("aGk=");
   * if (!err) log.info(utf8.decode(bytes)); // hi
   */
  decode(text) {
    return base64Decode(text, /[^A-Za-z0-9+/]/, "base64");
  },
};

/** Bytes as URL-safe base64 text (RFC 4648 section 5: "-" and "_", no padding), as in JWTs. */
export const base64url = {
  /**
   * Writes bytes as URL-safe base64 text, without padding.
   * @param {Uint8Array} bytes The bytes.
   * @returns {string} The text: only letters, digits, "-" and "_".
   * @example
   * base64url.encode(new Uint8Array([251, 255])); // "-_8"
   */
  encode(bytes) {
    return base64Encode(bytes, B64 + "-_", false);
  },
  /**
   * Reads URL-safe base64 text into bytes. Padding with "=" is accepted but not needed.
   * @param {string} text The URL-safe base64 text.
   * @returns {[Uint8Array, null] | [null, Err]} The bytes and null, or null and the error.
   * @example
   * const [bytes, err] = base64url.decode("-_8");
   * if (!err) log.info(hex.encode(bytes)); // fbff
   */
  decode(text) {
    return base64Decode(text, /[^A-Za-z0-9_-]/, "base64url");
  },
};

/** Text as UTF-8 bytes and back. */
export const utf8 = {
  /**
   * Writes text as UTF-8 bytes. Half of a surrogate pair on its own becomes U+FFFD.
   * @param {string} text The text.
   * @returns {Uint8Array} Its UTF-8 bytes.
   * @example
   * utf8.encode("é").length; // 2
   */
  encode(text) {
    textArg(text, "text");
    if (typeof TextEncoder === "function") return new TextEncoder().encode(text);
    // Without TextEncoder: one character at a time, as 1 to 4 bytes.
    const out = new Uint8Array(text.length * 3);
    let n = 0;
    for (let i = 0; i < text.length; i++) {
      let code = text.codePointAt(i) ?? 0;
      if (code > 0xffff) i++;
      else if (code >= 0xd800 && code <= 0xdfff) code = 0xfffd; // half a surrogate pair
      if (code < 0x80) {
        out[n++] = code;
        continue;
      }
      if (code < 0x800) {
        out[n++] = 0xc0 | (code >> 6);
      } else {
        if (code < 0x10000) {
          out[n++] = 0xe0 | (code >> 12);
        } else {
          out[n++] = 0xf0 | (code >> 18);
          out[n++] = 0x80 | ((code >> 12) & 0x3f);
        }
        out[n++] = 0x80 | ((code >> 6) & 0x3f);
      }
      out[n++] = 0x80 | (code & 0x3f);
    }
    return out.slice(0, n);
  },
  /**
   * Reads UTF-8 bytes as text. Bytes that are not UTF-8 become U+FFFD; a byte order mark at the
   * start is dropped.
   * @param {Uint8Array} bytes The UTF-8 bytes.
   * @returns {string} The text.
   * @example
   * utf8.decode(new Uint8Array([104, 105])); // "hi"
   */
  decode(bytes) {
    bytesArg(bytes, "bytes");
    if (typeof TextDecoder === "function") return new TextDecoder().decode(bytes);
    // Without TextDecoder: one sequence at a time, each wrong one giving one U+FFFD.
    let out = "";
    let i = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
    while (i < bytes.length) {
      const first = bytes[i++];
      const more = first < 0x80 ? 0 : first >= 0xc2 && first <= 0xdf ? 1 : first >= 0xe0 && first <= 0xef ? 2 : first >= 0xf0 && first <= 0xf4 ? 3 : -1;
      let code = more === 0 ? first : first & (0x3f >> more);
      // The second byte has a narrower range after E0, ED, F0 and F4 (no overlong forms, no surrogates).
      let low = first === 0xe0 ? 0xa0 : first === 0xf0 ? 0x90 : 0x80;
      let high = first === 0xed ? 0x9f : first === 0xf4 ? 0x8f : 0xbf;
      let left = more;
      while (left > 0 && i < bytes.length && bytes[i] >= low && bytes[i] <= high) {
        code = (code << 6) | (bytes[i++] & 0x3f);
        low = 0x80;
        high = 0xbf;
        left--;
      }
      out += left ? "\ufffd" : String.fromCodePoint(code);
    }
    return out;
  },
};

/**
 * The bytes to hash: text counts as its UTF-8 bytes.
 * @param {unknown} data
 * @param {string} what
 * @returns {Uint8Array}
 */
function dataArg(data, what) {
  if (typeof data === "string") return utf8.encode(data);
  if (data instanceof Uint8Array) return data;
  throw new TypeError(what + " must be text or a Uint8Array");
}

/**
 * The message followed by a 1 bit, zeros and its length in bits, as whole blocks of 64 bytes.
 * @param {Uint8Array} bytes
 * @returns {DataView}
 */
function padded(bytes) {
  const out = new Uint8Array((((bytes.length + 8) >> 6) + 1) << 6);
  out.set(bytes);
  out[bytes.length] = 0x80;
  const view = new DataView(out.buffer);
  view.setUint32(out.length - 8, Math.floor(bytes.length / 0x20000000));
  view.setUint32(out.length - 4, (bytes.length << 3) >>> 0);
  return view;
}

/**
 * @param {Int32Array} words
 * @returns {Uint8Array} The words as bytes, the high byte first.
 */
function wordBytes(words) {
  const out = new Uint8Array(words.length * 4);
  const view = new DataView(out.buffer);
  words.forEach((word, i) => view.setInt32(4 * i, word));
  return out;
}

// The hashes count in 32 bit words. They are kept in Int32Array, not Uint32Array: the bits are the
// same, and numbers that fit 32 bits with a sign are the fast ones in the script engine.

// The round constants of SHA-256 (FIPS 180-4, section 4.2.2).
const K256 = new Int32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/**
 * @param {Uint8Array} bytes
 * @returns {Uint8Array} The 32 bytes of the SHA-256 hash.
 */
function sha256Bytes(bytes) {
  const h = new Int32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Int32Array(64);
  const view = padded(bytes);
  for (let block = 0; block < view.byteLength; block += 64) {
    for (let t = 0; t < 16; t++) w[t] = view.getInt32(block + 4 * t);
    for (let t = 16; t < 64; t++) {
      const x = w[t - 15];
      const y = w[t - 2];
      const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
      const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
      w[t] = w[t - 16] + s0 + w[t - 7] + s1;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let t = 0; t < 64; t++) {
      const s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const t1 = (hh + s1 + ((e & f) ^ (~e & g)) + K256[t] + w[t]) | 0;
      const s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const t2 = (s0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) | 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }
    h[0] += a;
    h[1] += b;
    h[2] += c;
    h[3] += d;
    h[4] += e;
    h[5] += f;
    h[6] += g;
    h[7] += hh;
  }
  return wordBytes(h);
}

/**
 * The SHA-256 hash of text (as UTF-8) or of bytes.
 * @param {string | Uint8Array} data What to hash.
 * @returns {string} The hash as 64 hex characters.
 * @example
 * sha256("abc"); // "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
 */
export function sha256(data) {
  return hex.encode(sha256Bytes(dataArg(data, "data")));
}

/**
 * The SHA-1 hash of text (as UTF-8) or of bytes. SHA-1 is broken for signatures; use it only
 * where a protocol asks for it (WebSocket handshakes, old checksums).
 * @param {string | Uint8Array} data What to hash.
 * @returns {string} The hash as 40 hex characters.
 * @example
 * sha1("abc"); // "a9993e364706816aba3e25717850c26c9cd0d89d"
 */
export function sha1(data) {
  const h = new Int32Array([0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0]);
  const w = new Int32Array(80);
  const view = padded(dataArg(data, "data"));
  for (let block = 0; block < view.byteLength; block += 64) {
    for (let t = 0; t < 16; t++) w[t] = view.getInt32(block + 4 * t);
    for (let t = 16; t < 80; t++) {
      const x = w[t - 3] ^ w[t - 8] ^ w[t - 14] ^ w[t - 16];
      w[t] = (x << 1) | (x >>> 31);
    }
    let [a, b, c, d, e] = h;
    for (let t = 0; t < 80; t++) {
      const f = t < 20 ? (b & c) | (~b & d) : t < 40 ? b ^ c ^ d : t < 60 ? (b & c) | (b & d) | (c & d) : b ^ c ^ d;
      const k = t < 20 ? 0x5a827999 : t < 40 ? 0x6ed9eba1 : t < 60 ? 0x8f1bbcdc : 0xca62c1d6;
      const next = (((a << 5) | (a >>> 27)) + f + e + k + w[t]) | 0;
      e = d;
      d = c;
      c = (b << 30) | (b >>> 2);
      b = a;
      a = next;
    }
    h[0] += a;
    h[1] += b;
    h[2] += c;
    h[3] += d;
    h[4] += e;
  }
  return hex.encode(wordBytes(h));
}

/**
 * The HMAC of data with a secret key, using SHA-256 (RFC 2104): the usual way to sign a request
 * or a webhook.
 * @param {string | Uint8Array} key The secret key, as text (UTF-8) or bytes.
 * @param {string | Uint8Array} data What to sign.
 * @returns {string} The HMAC as 64 hex characters.
 * @example
 * hmacSha256("key", "The quick brown fox jumps over the lazy dog");
 * // "f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8"
 */
export function hmacSha256(key, data) {
  let secret = dataArg(key, "key");
  const message = dataArg(data, "data");
  if (secret.length > 64) secret = sha256Bytes(secret);
  const inner = new Uint8Array(64 + message.length);
  const outer = new Uint8Array(64 + 32);
  for (let i = 0; i < 64; i++) {
    const k = i < secret.length ? secret[i] : 0;
    inner[i] = k ^ 0x36;
    outer[i] = k ^ 0x5c;
  }
  inner.set(message, 64);
  outer.set(sha256Bytes(inner), 64);
  return hex.encode(sha256Bytes(outer));
}

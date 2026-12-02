// TextEncoder, TextDecoder, crypto.getRandomValues, crypto.randomUUID and structuredClone: web
// standards that QuickJS does not have. web.js evaluates this file when a script first uses one of
// them, and gets the function below: it returns the globals, and puts the UTF-8 helpers that
// web_url.js needs into `shared`.
(function (host, shared) {
  'use strict'
  const DOMException = globalThis.DOMException
  const tag = (cls, name) => Object.defineProperty(cls.prototype, Symbol.toStringTag, { value: name, configurable: true })

  // ---- UTF-8 ---------------------------------------------------------------------------------
  // Text to UTF-8 bytes. A surrogate without its partner becomes U+FFFD, as on the web.
  function utf8Encode(s) {
    const n = s.length
    // The size first, so that the array is exactly as large as needed: 1 byte below U+0080, 2 below
    // U+0800, 4 for a surrogate pair, 3 for the rest (also for half a pair, which becomes U+FFFD).
    let size = n
    for (let i = 0; i < n; i++) {
      const c = s.charCodeAt(i)
      if (c < 0x80) continue
      if (c < 0x800) {
        size += 1
      } else if (c >= 0xd800 && c < 0xdc00 && i + 1 < n && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
        size += 2 // two units, four bytes
        i++
      } else {
        size += 2
      }
    }
    const out = new Uint8Array(size)
    let o = 0
    for (let i = 0; i < n; i++) {
      let c = s.charCodeAt(i)
      if (c < 0x80) {
        out[o++] = c
        continue
      }
      if (c >= 0xd800 && c <= 0xdfff) {
        const next = c < 0xdc00 && i + 1 < n ? s.charCodeAt(i + 1) : 0
        if (next >= 0xdc00 && next <= 0xdfff) {
          c = 0x10000 + ((c - 0xd800) << 10) + (next - 0xdc00)
          i++
        } else {
          c = 0xfffd
        }
      }
      if (c < 0x800) {
        out[o++] = 0xc0 | (c >> 6)
      } else {
        if (c < 0x10000) {
          out[o++] = 0xe0 | (c >> 12)
        } else {
          out[o++] = 0xf0 | (c >> 18)
          out[o++] = 0x80 | ((c >> 12) & 0x3f)
        }
        out[o++] = 0x80 | ((c >> 6) & 0x3f)
      }
      out[o++] = 0x80 | (c & 0x3f)
    }
    return out
  }

  // UTF-8 bytes to text, by the decoder of the Encoding standard: every wrong or cut-off sequence
  // gives one U+FFFD, or a TypeError with `fatal`. With `keep` (streaming) a sequence that is cut
  // off at the end is not decoded: the number of bytes used is returned with the text.
  function utf8Decode(b, fatal, keep) {
    const n = b.length
    const units = []
    let out = ''
    let i = 0
    const bad = () => {
      if (fatal) throw new TypeError('The encoded data was not valid UTF-8')
      units.push(0xfffd)
    }
    while (i < n) {
      const first = b[i]
      if (first < 0x80) {
        units.push(first)
        i++
      } else {
        let need = 0
        let cp = 0
        let lower = 0x80
        let upper = 0xbf
        if (first >= 0xc2 && first <= 0xdf) {
          need = 1
          cp = first & 0x1f
        } else if (first >= 0xe0 && first <= 0xef) {
          need = 2
          cp = first & 0x0f
          if (first === 0xe0) lower = 0xa0
          if (first === 0xed) upper = 0x9f
        } else if (first >= 0xf0 && first <= 0xf4) {
          need = 3
          cp = first & 0x07
          if (first === 0xf0) lower = 0x90
          if (first === 0xf4) upper = 0x8f
        }
        let j = i + 1
        if (!need) {
          bad()
        } else {
          while (need && j < n && b[j] >= lower && b[j] <= upper) {
            cp = (cp << 6) | (b[j++] & 0x3f)
            lower = 0x80
            upper = 0xbf
            need--
          }
          if (need) {
            if (j >= n && keep) break
            bad()
          } else if (cp > 0xffff) {
            units.push(0xd800 + ((cp - 0x10000) >> 10), 0xdc00 + ((cp - 0x10000) & 0x3ff))
          } else {
            units.push(cp)
          }
        }
        i = j
      }
      if (units.length >= 4096) {
        out += String.fromCharCode.apply(null, units)
        units.length = 0
      }
    }
    out += String.fromCharCode.apply(null, units)
    return keep ? [out, i] : out
  }

  // The bytes of an ArrayBuffer or of any view on one.
  function bytesOf(v, what) {
    if (v instanceof ArrayBuffer) return new Uint8Array(v)
    if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer, v.byteOffset, v.byteLength)
    throw new TypeError(what + ' must be an ArrayBuffer or a typed array')
  }

  class TextEncoder {
    get encoding() {
      return 'utf-8'
    }
    encode(text = '') {
      return utf8Encode(`${text}`)
    }
    encodeInto(text, into) {
      if (!(into instanceof Uint8Array)) throw new TypeError('The second argument must be a Uint8Array')
      const s = `${text}`
      let read = 0
      let written = 0
      // Whole characters only: one that does not fit any more ends the copy.
      for (const ch of s) {
        const b = utf8Encode(ch)
        if (written + b.length > into.length) break
        into.set(b, written)
        written += b.length
        read += ch.length
      }
      return { read, written }
    }
  }
  tag(TextEncoder, 'TextEncoder')

  class TextDecoder {
    #fatal
    #ignoreBOM
    #left = null // bytes of a cut-off sequence, kept between calls with { stream: true }
    #started = false // a streamed text has given its first character (the place of a BOM)
    constructor(label = 'utf-8', options = {}) {
      const name = `${label}`.trim().toLowerCase()
      if (name !== 'utf-8' && name !== 'utf8' && name !== 'unicode-1-1-utf-8') throw new RangeError('TextDecoder: only UTF-8 is supported, not "' + label + '"')
      this.#fatal = !!(options && options.fatal)
      this.#ignoreBOM = !!(options && options.ignoreBOM)
    }
    get encoding() {
      return 'utf-8'
    }
    get fatal() {
      return this.#fatal
    }
    get ignoreBOM() {
      return this.#ignoreBOM
    }
    decode(input, options) {
      let b = input === undefined ? new Uint8Array(0) : bytesOf(input, 'The data')
      const stream = !!(options && options.stream)
      if (this.#left) {
        const joined = new Uint8Array(this.#left.length + b.length)
        joined.set(this.#left)
        joined.set(b, this.#left.length)
        b = joined
        this.#left = null
      }
      let text
      try {
        if (stream) {
          const [part, used] = utf8Decode(b, this.#fatal, true)
          text = part
          if (used < b.length) this.#left = b.slice(used)
        } else {
          text = utf8Decode(b, this.#fatal, false)
        }
      } catch (e) {
        this.#started = false
        throw e
      }
      // A byte order mark is dropped, but only at the very start of the text.
      if (text && !this.#started) {
        if (!this.#ignoreBOM && text.charCodeAt(0) === 0xfeff) text = text.slice(1)
        this.#started = true
      }
      if (!stream) this.#started = false
      return text
    }
  }
  tag(TextDecoder, 'TextDecoder')

  // ---- crypto --------------------------------------------------------------------------------
  // The bytes come from the host (wasi:random), never from Math.random.
  const random = (n) => {
    const bytes = host.random(n)
    if (bytes.length !== n) throw new Error('The device gave no random numbers')
    return bytes
  }
  const crypto = {
    getRandomValues(array) {
      const ok = ArrayBuffer.isView(array) && !(array instanceof DataView) && !/^Float/.test(array.constructor.name)
      if (!ok) throw new DOMException('crypto.getRandomValues needs an integer typed array', 'TypeMismatchError')
      if (array.byteLength > 65536) throw new DOMException('crypto.getRandomValues fills at most 65536 bytes per call', 'QuotaExceededError')
      const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength)
      for (let at = 0; at < bytes.length; at += 256) bytes.set(random(Math.min(256, bytes.length - at)), at)
      return array
    },
    randomUUID() {
      const b = random(16)
      b[6] = (b[6] & 0x0f) | 0x40 // version 4
      b[8] = (b[8] & 0x3f) | 0x80 // variant 1
      let s = ''
      for (let i = 0; i < 16; i++) s += (i === 4 || i === 6 || i === 8 || i === 10 ? '-' : '') + (b[i] + 256).toString(16).slice(1)
      return s
    },
  }
  Object.defineProperty(crypto, Symbol.toStringTag, { value: 'Crypto' })

  // ---- structuredClone -----------------------------------------------------------------------
  const ERRORS = Object.assign(Object.create(null), { Error, EvalError, RangeError, ReferenceError, SyntaxError, TypeError, URIError })
  const cannot = (what) => new DOMException('structuredClone: ' + what + ' cannot be cloned', 'DataCloneError')
  function clone(v, seen) {
    const type = typeof v
    if (type === 'function') throw cannot('a function')
    if (type === 'symbol') throw cannot('a symbol')
    if (type !== 'object' || v === null) return v
    const known = seen.get(v)
    if (known !== undefined) return known
    let out
    if (Array.isArray(v)) {
      out = new Array(v.length)
    } else if (v instanceof Date) {
      out = new Date(v.getTime())
    } else if (v instanceof RegExp) {
      out = new RegExp(v.source, v.flags)
    } else if (v instanceof Boolean || v instanceof Number || v instanceof String || (typeof BigInt === 'function' && v instanceof BigInt)) {
      out = Object(v.valueOf())
    } else if (v instanceof ArrayBuffer) {
      out = v.slice(0)
    } else if (ArrayBuffer.isView(v)) {
      // A view keeps looking at the same part of the (cloned, and shared between views) buffer.
      const buffer = clone(v.buffer, seen)
      out = v instanceof DataView ? new DataView(buffer, v.byteOffset, v.byteLength) : new v.constructor(buffer, v.byteOffset, v.length)
    } else if (v instanceof Map) {
      out = new Map()
      seen.set(v, out)
      for (const [key, value] of [...v]) out.set(clone(key, seen), clone(value, seen))
      return out
    } else if (v instanceof Set) {
      out = new Set()
      seen.set(v, out)
      for (const value of [...v]) out.add(clone(value, seen))
      return out
    } else if (v instanceof Error) {
      // As on the web: the name (one of the standard ones, else "Error"), message, stack and cause.
      const name = `${v.name}`
      out = new (ERRORS[name] || Error)()
      seen.set(v, out)
      const own = (key, value) => Object.defineProperty(out, key, { value, writable: true, configurable: true, enumerable: false })
      if (Object.prototype.hasOwnProperty.call(v, 'message')) own('message', `${v.message}`)
      own('stack', typeof v.stack === 'string' ? v.stack : '')
      if (Object.prototype.hasOwnProperty.call(v, 'cause')) own('cause', clone(v.cause, seen))
      return out
    } else if (v instanceof WeakMap || v instanceof WeakSet || v instanceof Promise || (typeof WeakRef === 'function' && v instanceof WeakRef)) {
      throw cannot('a ' + v.constructor.name)
    } else {
      out = {}
    }
    seen.set(v, out)
    if (Array.isArray(v) || out.constructor === Object) {
      for (const key of Object.keys(v)) out[key] = clone(v[key], seen)
    }
    return out
  }
  function structuredClone(value, options) {
    if (!arguments.length) throw new TypeError('structuredClone needs one argument')
    if (options && options.transfer && options.transfer.length) throw cannot('with "transfer" (not supported here) a value')
    return clone(value, new Map())
  }

  shared.utf8Encode = utf8Encode
  shared.utf8Decode = utf8Decode
  return { TextEncoder, TextDecoder, crypto: Object.freeze(crypto), structuredClone }
})

// URL and URLSearchParams. web.js evaluates this file when a script first uses one of them (after
// web_core.js, whose UTF-8 helpers come in through `shared`), and gets the function below.
(function (host, shared) {
  'use strict'
  const { utf8Encode, utf8Decode } = shared
  const tag = (cls, name) => Object.defineProperty(cls.prototype, Symbol.toStringTag, { value: name, configurable: true })

  // ---- URL, URLSearchParams ------------------------------------------------------------------
  // The parser of the URL standard (https://url.spec.whatwg.org/), state by state. Left out: the
  // "file" scheme's own rules (file: is read like any other non-special scheme), and IDNA: a host
  // name with letters outside ASCII is lowercased and kept as it is, not turned into Punycode.
  // The special schemes and their default ports. (No prototype: "constructor:" is a scheme too.)
  const PORTS = Object.assign(Object.create(null), { ftp: 21, http: 80, https: 443, ws: 80, wss: 443 })
  const special = (url) => PORTS[url.scheme] !== undefined
  // The percent-encode sets: C0 controls and everything above "~" always, plus these characters.
  const SET_C0 = ''
  const SET_FRAGMENT = ' "<>`'
  const SET_QUERY = ' "#<>'
  const SET_SPECIAL_QUERY = ' "#<>\''
  const SET_PATH = ' "#<>?^`{}'
  const SET_USERINFO = ' "#<>?^`{}/:;=@[\\]|'
  const HEX = '0123456789ABCDEF'
  const escape = (byte) => '%' + HEX[byte >> 4] + HEX[byte & 15]
  function encode(s, set) {
    let out = ''
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i)
      if (c > 0x1f && c < 0x7f && set.indexOf(s[i]) < 0) {
        out += s[i]
      } else if (c < 0x80) {
        out += escape(c)
      } else {
        const pair = c >= 0xd800 && c < 0xdc00 && i + 1 < s.length && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00
        const b = utf8Encode(pair ? s.slice(i, i + 2) : s[i])
        for (let k = 0; k < b.length; k++) out += escape(b[k])
        if (pair) i++
      }
    }
    return out
  }
  const isHex = (c) => (c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102)
  // "%41" to "A": on the UTF-8 bytes, which are then read as UTF-8 again (bad ones give U+FFFD).
  function unescape(s) {
    if (s.indexOf('%') < 0) return s
    const b = utf8Encode(s)
    let n = 0
    for (let i = 0; i < b.length; i++) {
      if (b[i] === 37 && i + 2 < b.length && isHex(b[i + 1]) && isHex(b[i + 2])) {
        b[n++] = parseInt(String.fromCharCode(b[i + 1], b[i + 2]), 16)
        i += 2
      } else {
        b[n++] = b[i]
      }
    }
    return utf8Decode(b.subarray(0, n), false, false)
  }

  // One number of an IPv4 address: decimal, 0x hex or 0 octal. NaN when it is none.
  function ipv4Number(s) {
    if (s === '') return NaN
    let radix = 10
    if (s.length >= 2 && s[0] === '0' && (s[1] === 'x' || s[1] === 'X')) {
      s = s.slice(2)
      radix = 16
    } else if (s.length >= 2 && s[0] === '0') {
      s = s.slice(1)
      radix = 8
    }
    if (s === '') return 0
    const digits = radix === 10 ? /^[0-9]+$/ : radix === 16 ? /^[0-9A-Fa-f]+$/ : /^[0-7]+$/
    return digits.test(s) ? parseInt(s, radix) : NaN
  }
  function endsInNumber(host) {
    const parts = host.split('.')
    if (parts[parts.length - 1] === '') {
      if (parts.length === 1) return false
      parts.pop()
    }
    const last = parts[parts.length - 1]
    return /^[0-9]+$/.test(last) || !Number.isNaN(ipv4Number(last))
  }
  // "0x7f.1" to "127.0.0.1"; null when it is not an address.
  function ipv4(host) {
    const parts = host.split('.')
    if (parts[parts.length - 1] === '' && parts.length > 1) parts.pop()
    if (parts.length > 4) return null
    const numbers = parts.map(ipv4Number)
    if (numbers.some(Number.isNaN)) return null
    const last = numbers.pop()
    if (numbers.some((n) => n > 255) || last >= 256 ** (4 - numbers.length)) return null
    let address = last
    numbers.forEach((n, i) => {
      address += n * 256 ** (3 - i)
    })
    return [address >>> 24, (address >>> 16) & 255, (address >>> 8) & 255, address & 255].join('.')
  }
  // The inside of "[...]" as its shortest form ("::1"); null when it is not an IPv6 address.
  function ipv6(s) {
    const address = [0, 0, 0, 0, 0, 0, 0, 0]
    const code = (i) => (i < s.length ? s.charCodeAt(i) : -1)
    let piece = 0
    let compress = -1
    let p = 0
    if (s[0] === ':') {
      if (s[1] !== ':') return null
      p = 2
      compress = ++piece
    }
    while (p < s.length) {
      if (piece === 8) return null
      if (s[p] === ':') {
        if (compress >= 0) return null
        p++
        compress = ++piece
        continue
      }
      let value = 0
      let length = 0
      while (length < 4 && isHex(code(p))) {
        value = value * 16 + parseInt(s[p], 16)
        p++
        length++
      }
      if (s[p] === '.') {
        // The last 32 bits written as an IPv4 address.
        if (length === 0 || piece > 6) return null
        p -= length
        let seen = 0
        while (p < s.length) {
          let part = -1
          if (seen > 0) {
            if (s[p] === '.' && seen < 4) p++
            else return null
          }
          if (!(code(p) >= 48 && code(p) <= 57)) return null
          while (code(p) >= 48 && code(p) <= 57) {
            const digit = code(p) - 48
            if (part === -1) part = digit
            else if (part === 0) return null
            else part = part * 10 + digit
            if (part > 255) return null
            p++
          }
          address[piece] = address[piece] * 256 + part
          seen++
          if (seen === 2 || seen === 4) piece++
        }
        if (seen !== 4) return null
        break
      } else if (s[p] === ':') {
        p++
        if (p >= s.length) return null
      } else if (p < s.length) {
        return null
      }
      address[piece++] = value
    }
    if (compress >= 0) {
      let swaps = piece - compress
      piece = 7
      while (piece !== 0 && swaps > 0) {
        const other = compress + swaps - 1
        const t = address[other]
        address[other] = address[piece]
        address[piece] = t
        piece--
        swaps--
      }
    } else if (piece !== 8) {
      return null
    }
    // Shortest form: the first longest run of two or more zero pieces becomes "::".
    let best = -1
    let bestLength = 1
    for (let i = 0; i < 8; i++) {
      let j = i
      while (j < 8 && address[j] === 0) j++
      if (j - i > bestLength) {
        best = i
        bestLength = j - i
      }
      if (j > i) i = j
    }
    let out = ''
    for (let i = 0; i < 8; i++) {
      if (i === best) {
        out += i === 0 ? '::' : ':'
        i += bestLength - 1
        continue
      }
      out += address[i].toString(16)
      if (i !== 7) out += ':'
    }
    return out
  }
  // A host as it is written in a URL; null when it is not valid.
  function parseHost(input, opaque) {
    if (input[0] === '[') {
      if (input[input.length - 1] !== ']') return null
      const address = ipv6(input.slice(1, -1))
      return address === null ? null : '[' + address + ']'
    }
    if (opaque) return /[\0\t\n\r #/:<>?@[\\\]^|]/.test(input) ? null : encode(input, SET_C0)
    const domain = unescape(input).toLowerCase()
    if (domain === '' || /[\0-\u0020#%/:<>?@[\\\]^|\u007f\ufffd]/.test(domain)) return null
    return endsInNumber(domain) ? ipv4(domain) : domain
  }

  const dot = (s) => s === '.' || s.toLowerCase() === '%2e'
  const dots = (s) => {
    s = s.toLowerCase()
    return s === '..' || s === '.%2e' || s === '%2e.' || s === '%2e%2e'
  }
  const opaquePath = (url) => typeof url.path === 'string'
  // The states of the parser; a setter starts in one of them and changes the URL it is given.
  const SCHEME_START = 1, SCHEME = 2, NO_SCHEME = 3, SPECIAL_RELATIVE_OR_AUTHORITY = 4, PATH_OR_AUTHORITY = 5, RELATIVE = 6
  const RELATIVE_SLASH = 7, SPECIAL_AUTHORITY_SLASHES = 8, SPECIAL_AUTHORITY_IGNORE_SLASHES = 9, AUTHORITY = 10, HOST = 11
  const HOSTNAME = 12, PORT = 13, PATH_START = 14, PATH = 15, OPAQUE_PATH = 16, QUERY = 17, FRAGMENT = 18

  // Parses `input` (against `base`, a parsed URL or null) into a new URL record, or returns null.
  // With `url` and `override` it is a setter: it changes `url` and returns false when it failed.
  function parse(input, base, url, override) {
    if (!url) {
      url = { scheme: '', username: '', password: '', host: null, port: null, path: [], query: null, fragment: null }
      // Leading and trailing control characters and spaces go; found with two index walks, because
      // a regular expression for it takes quadratic time on a long run of spaces in the middle.
      let from = 0
      let to = input.length
      while (from < to && input.charCodeAt(from) <= 0x20) from++
      while (to > from && input.charCodeAt(to - 1) <= 0x20) to--
      input = input.slice(from, to)
    }
    const chars = Array.from(input.replace(/[\t\n\r]/g, ''))
    const fail = override ? false : null
    let state = override || SCHEME_START
    let buffer = ''
    let at = false
    let bracket = false
    let passwordSeen = false
    for (let p = 0; p <= chars.length; p++) {
      const c = chars[p] // undefined at the end
      const end = c === undefined || c === '/' || c === '?' || c === '#' || (c === '\\' && special(url))
      switch (state) {
        case SCHEME_START:
          if (c !== undefined && /^[A-Za-z]$/.test(c)) {
            buffer += c.toLowerCase()
            state = SCHEME
          } else if (!override) {
            state = NO_SCHEME
            p--
          } else {
            return fail
          }
          break
        case SCHEME:
          if (c !== undefined && /^[A-Za-z0-9+.-]$/.test(c)) {
            buffer += c.toLowerCase()
          } else if (c === ':') {
            if (override) {
              if ((PORTS[buffer] !== undefined) !== special(url)) return true
              url.scheme = buffer
              if (url.port === PORTS[buffer]) url.port = null
              return true
            }
            url.scheme = buffer
            buffer = ''
            if (special(url)) {
              state = base && base.scheme === url.scheme ? SPECIAL_RELATIVE_OR_AUTHORITY : SPECIAL_AUTHORITY_SLASHES
            } else if (chars[p + 1] === '/') {
              state = PATH_OR_AUTHORITY
              p++
            } else {
              url.path = ''
              state = OPAQUE_PATH
            }
          } else if (!override) {
            buffer = ''
            state = NO_SCHEME
            p = -1
          } else {
            return fail
          }
          break
        case NO_SCHEME:
          if (!base || (opaquePath(base) && c !== '#')) return fail
          if (opaquePath(base)) {
            url.scheme = base.scheme
            url.path = base.path
            url.query = base.query
            url.fragment = ''
            state = FRAGMENT
          } else {
            state = RELATIVE
            p--
          }
          break
        case SPECIAL_RELATIVE_OR_AUTHORITY:
          if (c === '/' && chars[p + 1] === '/') {
            state = SPECIAL_AUTHORITY_IGNORE_SLASHES
            p++
          } else {
            state = RELATIVE
            p--
          }
          break
        case PATH_OR_AUTHORITY:
          if (c === '/') {
            state = AUTHORITY
          } else {
            state = PATH
            p--
          }
          break
        case RELATIVE:
          url.scheme = base.scheme
          if (c === '/' || (c === '\\' && special(url))) {
            state = RELATIVE_SLASH
          } else {
            url.username = base.username
            url.password = base.password
            url.host = base.host
            url.port = base.port
            url.path = base.path.slice()
            url.query = base.query
            if (c === '?') {
              url.query = ''
              state = QUERY
            } else if (c === '#') {
              url.fragment = ''
              state = FRAGMENT
            } else if (c !== undefined) {
              url.query = null
              url.path.pop()
              state = PATH
              p--
            }
          }
          break
        case RELATIVE_SLASH:
          if (special(url) && (c === '/' || c === '\\')) {
            state = SPECIAL_AUTHORITY_IGNORE_SLASHES
          } else if (c === '/') {
            state = AUTHORITY
          } else {
            url.username = base.username
            url.password = base.password
            url.host = base.host
            url.port = base.port
            state = PATH
            p--
          }
          break
        case SPECIAL_AUTHORITY_SLASHES:
          state = SPECIAL_AUTHORITY_IGNORE_SLASHES
          if (c === '/' && chars[p + 1] === '/') p++
          else p--
          break
        case SPECIAL_AUTHORITY_IGNORE_SLASHES:
          if (c !== '/' && c !== '\\') {
            state = AUTHORITY
            p--
          }
          break
        case AUTHORITY:
          if (c === '@') {
            if (at) buffer = '%40' + buffer
            at = true
            for (const ch of buffer) {
              if (ch === ':' && !passwordSeen) passwordSeen = true
              else if (passwordSeen) url.password += encode(ch, SET_USERINFO)
              else url.username += encode(ch, SET_USERINFO)
            }
            buffer = ''
          } else if (end) {
            if (at && buffer === '') return fail
            p -= Array.from(buffer).length + 1
            buffer = ''
            state = HOST
          } else {
            buffer += c
          }
          break
        case HOST:
        case HOSTNAME:
          if (c === ':' && !bracket) {
            if (buffer === '' || override === HOSTNAME) return fail
            url.host = parseHost(buffer, !special(url))
            if (url.host === null) return fail
            buffer = ''
            state = PORT
          } else if (end) {
            p--
            if (special(url) && buffer === '') return fail
            if (override && buffer === '' && (url.username !== '' || url.password !== '' || url.port !== null)) return fail
            const host = parseHost(buffer, !special(url))
            if (host === null) return fail
            url.host = host
            buffer = ''
            state = PATH_START
            if (override) return true
          } else {
            if (c === '[') bracket = true
            if (c === ']') bracket = false
            buffer += c
          }
          break
        case PORT:
          if (c !== undefined && c >= '0' && c <= '9') {
            buffer += c
          } else if (end || override) {
            if (buffer !== '') {
              const port = parseInt(buffer, 10)
              if (port > 65535) return fail
              url.port = port === PORTS[url.scheme] ? null : port
              buffer = ''
              if (override) return true
            }
            if (override) return fail
            state = PATH_START
            p--
          } else {
            return fail
          }
          break
        case PATH_START:
          if (special(url)) {
            state = PATH
            if (c !== '/' && c !== '\\') p--
          } else if (!override && c === '?') {
            url.query = ''
            state = QUERY
          } else if (!override && c === '#') {
            url.fragment = ''
            state = FRAGMENT
          } else if (c !== undefined) {
            state = PATH
            if (c !== '/') p--
          } else if (override && url.host === null) {
            url.path.push('')
          }
          break
        case PATH: {
          const slash = c === '/' || (c === '\\' && special(url))
          if (c === undefined || slash || (!override && (c === '?' || c === '#'))) {
            if (dots(buffer)) {
              url.path.pop()
              if (!slash) url.path.push('')
            } else if (dot(buffer)) {
              if (!slash) url.path.push('')
            } else {
              url.path.push(buffer)
            }
            buffer = ''
            if (c === '?') {
              url.query = ''
              state = QUERY
            } else if (c === '#') {
              url.fragment = ''
              state = FRAGMENT
            }
          } else {
            buffer += encode(c, SET_PATH)
          }
          break
        }
        case OPAQUE_PATH:
          if (c === '?') {
            url.query = ''
            state = QUERY
          } else if (c === '#') {
            url.fragment = ''
            state = FRAGMENT
          } else if (c === ' ') {
            // A space right before the query or fragment is escaped, so it survives a round trip.
            url.path += chars[p + 1] === '?' || chars[p + 1] === '#' ? '%20' : ' '
          } else if (c !== undefined) {
            url.path += encode(c, SET_C0)
          }
          break
        case QUERY:
          if (c === undefined || (!override && c === '#')) {
            url.query += encode(buffer, special(url) ? SET_SPECIAL_QUERY : SET_QUERY)
            buffer = ''
            if (c === '#') {
              url.fragment = ''
              state = FRAGMENT
            }
          } else {
            buffer += c
          }
          break
        case FRAGMENT:
          if (c !== undefined) url.fragment += encode(c, SET_FRAGMENT)
          break
      }
    }
    return override ? true : url
  }

  function serialize(url, noFragment) {
    let out = url.scheme + ':'
    if (url.host !== null) {
      out += '//'
      if (url.username !== '' || url.password !== '') out += url.username + (url.password !== '' ? ':' + url.password : '') + '@'
      out += url.host + (url.port !== null ? ':' + url.port : '')
    } else if (!opaquePath(url) && url.path.length > 1 && url.path[0] === '') {
      out += '/.'
    }
    out += pathOf(url)
    if (url.query !== null) out += '?' + url.query
    if (!noFragment && url.fragment !== null) out += '#' + url.fragment
    return out
  }
  const pathOf = (url) => (opaquePath(url) ? url.path : url.path.map((s) => '/' + s).join(''))

  // application/x-www-form-urlencoded: "a=1&b=x+y" to pairs and back.
  const text = (v) => `${v}`.toWellFormed()
  function formParse(s) {
    const list = []
    for (const part of s.split('&')) {
      if (part === '') continue
      const eq = part.indexOf('=')
      const name = eq < 0 ? part : part.slice(0, eq)
      const value = eq < 0 ? '' : part.slice(eq + 1)
      list.push([unescape(name.replace(/\+/g, ' ')), unescape(value.replace(/\+/g, ' '))])
    }
    return list
  }
  // encodeURIComponent leaves A-Z a-z 0-9 - _ . ! ~ * ' ( ) alone; forms also escape ! ~ ' ( ).
  const formEscape = (s) => encodeURIComponent(s).replace(/[!'()~]/g, (c) => escape(c.charCodeAt(0))).replace(/%20/g, '+')
  const formSerialize = (list) => list.map(([name, value]) => formEscape(name) + '=' + formEscape(value)).join('&')
  // A change through `searchParams` only marks the record's query as stale (`stale` is the new list
  // of pairs): the text is built here, when it is read. Thousands of appends stay cheap that way.
  const settle = (record) => {
    if (record.stale) {
      record.query = record.stale.length ? formSerialize(record.stale) : null
      record.stale = null
    }
    return record
  }

  // The two classes reach each other's private parts through these, set in static blocks.
  let listOf, adopt, recordOf
  class URLSearchParams {
    #list = []
    #url = null // the URL record this object is the `searchParams` of
    static {
      listOf = (params) => params.#list
      adopt = (params, record) => {
        params.#url = record
        params.#list = record.query === null ? [] : formParse(record.query)
      }
    }
    constructor(init = '') {
      if ((typeof init === 'object' && init !== null) || typeof init === 'function') {
        if (typeof init[Symbol.iterator] === 'function') {
          for (const pair of init) {
            const both = pair === null || typeof pair !== 'object' ? [] : Array.from(pair)
            if (both.length !== 2) throw new TypeError('URLSearchParams: every item must be a [name, value] pair')
            this.#list.push([text(both[0]), text(both[1])])
          }
        } else {
          for (const key of Object.keys(init)) this.#list.push([text(key), text(init[key])])
        }
      } else {
        const s = text(init)
        this.#list = formParse(s[0] === '?' ? s.slice(1) : s)
      }
    }
    #changed() {
      const url = this.#url
      if (url) url.stale = this.#list
    }
    get size() {
      return this.#list.length
    }
    append(name, value) {
      this.#list.push([text(name), text(value)])
      this.#changed()
    }
    delete(name, value) {
      name = text(name)
      const v = value === undefined ? undefined : text(value)
      this.#list = this.#list.filter((pair) => !(pair[0] === name && (v === undefined || pair[1] === v)))
      this.#changed()
    }
    get(name) {
      name = text(name)
      const pair = this.#list.find((p) => p[0] === name)
      return pair ? pair[1] : null
    }
    getAll(name) {
      name = text(name)
      return this.#list.filter((p) => p[0] === name).map((p) => p[1])
    }
    has(name, value) {
      name = text(name)
      const v = value === undefined ? undefined : text(value)
      return this.#list.some((p) => p[0] === name && (v === undefined || p[1] === v))
    }
    set(name, value) {
      name = text(name)
      value = text(value)
      const first = this.#list.find((p) => p[0] === name)
      if (first) {
        first[1] = value
        this.#list = this.#list.filter((p) => p === first || p[0] !== name)
      } else {
        this.#list.push([name, value])
      }
      this.#changed()
    }
    sort() {
      // By name, in UTF-16 code unit order; pairs with the same name keep their order.
      this.#list.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
      this.#changed()
    }
    forEach(fn, thisArg) {
      if (typeof fn !== 'function') throw new TypeError('The first argument must be a function')
      for (let i = 0; i < this.#list.length; i++) fn.call(thisArg, this.#list[i][1], this.#list[i][0], this)
    }
    *entries() {
      for (let i = 0; i < this.#list.length; i++) yield [this.#list[i][0], this.#list[i][1]]
    }
    *keys() {
      for (let i = 0; i < this.#list.length; i++) yield this.#list[i][0]
    }
    *values() {
      for (let i = 0; i < this.#list.length; i++) yield this.#list[i][1]
    }
    [Symbol.iterator]() {
      return this.entries()
    }
    toString() {
      return formSerialize(this.#list)
    }
  }
  tag(URLSearchParams, 'URLSearchParams')

  class URL {
    #url
    #params = new URLSearchParams()
    static {
      recordOf = (url) => settle(url.#url)
    }
    constructor(url, base) {
      if (!arguments.length) throw new TypeError('URL needs one argument')
      let from = null
      if (base !== undefined) {
        from = base instanceof URL ? recordOf(base) : parse(text(base), null)
        if (!from) throw new TypeError('Invalid base URL: ' + base)
      }
      const record = parse(url instanceof URL ? url.href : text(url), from)
      if (!record) throw new TypeError('Invalid URL: ' + url)
      this.#url = record
      adopt(this.#params, record)
    }
    static canParse(url, base) {
      return URL.parse(url, base) !== null
    }
    static parse(url, base) {
      try {
        return new URL(url, base)
      } catch (e) {
        return null
      }
    }
    get href() {
      return serialize(settle(this.#url))
    }
    set href(value) {
      const record = parse(text(value), null)
      if (!record) throw new TypeError('Invalid URL: ' + value)
      this.#url = record
      adopt(this.#params, record)
    }
    get origin() {
      const u = this.#url
      return special(u) ? u.scheme + '://' + u.host + (u.port !== null ? ':' + u.port : '') : 'null'
    }
    get protocol() {
      return this.#url.scheme + ':'
    }
    set protocol(value) {
      parse(text(value) + ':', null, this.#url, SCHEME_START)
    }
    get username() {
      return this.#url.username
    }
    set username(value) {
      if (this.#url.host) this.#url.username = encode(text(value), SET_USERINFO)
    }
    get password() {
      return this.#url.password
    }
    set password(value) {
      if (this.#url.host) this.#url.password = encode(text(value), SET_USERINFO)
    }
    get host() {
      const u = this.#url
      return u.host === null ? '' : u.host + (u.port !== null ? ':' + u.port : '')
    }
    set host(value) {
      if (!opaquePath(this.#url)) parse(text(value), null, this.#url, HOST)
    }
    get hostname() {
      return this.#url.host === null ? '' : this.#url.host
    }
    set hostname(value) {
      if (!opaquePath(this.#url)) parse(text(value), null, this.#url, HOSTNAME)
    }
    get port() {
      return this.#url.port === null ? '' : String(this.#url.port)
    }
    set port(value) {
      if (!this.#url.host) return
      value = text(value)
      if (value === '') this.#url.port = null
      else parse(value, null, this.#url, PORT)
    }
    get pathname() {
      return pathOf(this.#url)
    }
    set pathname(value) {
      if (opaquePath(this.#url)) return
      this.#url.path = []
      parse(text(value), null, this.#url, PATH_START)
    }
    get search() {
      return settle(this.#url).query ? '?' + this.#url.query : ''
    }
    set search(value) {
      value = text(value)
      this.#url.stale = null
      if (value === '') {
        this.#url.query = null
      } else {
        this.#url.query = ''
        parse(value[0] === '?' ? value.slice(1) : value, null, this.#url, QUERY)
      }
      adopt(this.#params, this.#url)
    }
    get searchParams() {
      return this.#params
    }
    get hash() {
      return this.#url.fragment ? '#' + this.#url.fragment : ''
    }
    set hash(value) {
      value = text(value)
      if (value === '') {
        this.#url.fragment = null
      } else {
        this.#url.fragment = ''
        parse(value[0] === '#' ? value.slice(1) : value, null, this.#url, FRAGMENT)
      }
    }
    toString() {
      return this.href
    }
    toJSON() {
      return this.href
    }
  }
  tag(URL, 'URL')
  return { URL, URLSearchParams }
})

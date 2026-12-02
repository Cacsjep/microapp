// Docs of the shipped libraries (std/<name>), read from their own source: the comment at the top
// of the file and the JSDoc comment before every export. The result has the shape of a binding
// package in docs.json, so the docs panel shows both in the same way.

// A JSDoc type in braces at the start of `text`: [type, rest]. Types hold braces themselves.
function braced(text) {
  if (text[0] !== '{') return ['', text]
  let depth = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '{') depth++
    else if (text[i] === '}' && --depth === 0) return [text.slice(1, i).trim(), text.slice(i + 1).trim()]
  }
  return ['', text]
}

// The parts of one JSDoc comment (its lines without the leading " * ").
function jsdoc(lines) {
  const doc = { text: [], params: [], returns: '', returnsDoc: '', example: [] }
  let tag = ''
  for (const line of lines) {
    const m = /^@(\w+)\s*(.*)$/.exec(line.trim())
    if (!m) {
      if (tag === 'example') doc.example.push(line)
      else if (tag === 'param' && doc.params.length) doc.params[doc.params.length - 1].doc += ' ' + line.trim()
      else if (tag === 'returns') doc.returnsDoc += ' ' + line.trim()
      else if (!tag) doc.text.push(line.trim())
      continue
    }
    tag = m[1] === 'return' ? 'returns' : m[1]
    if (tag === 'param') {
      const [type, rest] = braced(m[2])
      const p = /^(\[?[\w.]+(?:=[^\]]*)?\]?)\s*(.*)$/.exec(rest) || [0, rest, '']
      const optional = p[1].startsWith('[')
      doc.params.push({ name: p[1].replace(/^\[|\]$/g, '').replace(/=.*$/, '') + (optional ? '?' : ''), type, doc: p[2] })
    } else if (tag === 'returns') {
      const [type, rest] = braced(m[2])
      doc.returns = type
      doc.returnsDoc = rest
    } else if (tag === 'example' && m[2]) doc.example.push(m[2])
  }
  const text = doc.text.join(' ').trim()
  // The first sentence is the summary, the rest the description.
  const cut = /^(.*?[.:])\s+(?=[A-Z`])/.exec(text)
  doc.summary = cut ? cut[1] : text
  doc.description = cut ? text.slice(cut[0].length) : ''
  doc.returnsDoc = doc.returnsDoc.trim()
  while (doc.example.length && !doc.example[doc.example.length - 1].trim()) doc.example.pop()
  return doc
}

/** @param {{ path: string, text: string }} file A library: `std/<name>.js` and its source. */
export function libraryDocs(file) {
  const name = file.path.replace(/\.js$/, '')
  const lines = file.text.split(/\r?\n/)
  // The comment at the top: what the library is for.
  const head = []
  for (const line of lines) {
    if (!line.startsWith('//')) break
    head.push(line.replace(/^\/\/ ?/, ''))
  }
  const about = []
  for (const line of head) {
    if (!line.trim()) break
    about.push(line.trim())
  }
  const summary = about.join(' ').replace(new RegExp('^' + name.replace('/', '\\/') + ':\\s*'), '')
  const lib = { name, lib: true, path: file.path, version: '', summary: summary.charAt(0).toUpperCase() + summary.slice(1), types: [], functions: [] }

  const add = (owner, fn, args, doc) => {
    const params = doc.params.filter((p) => !p.name.includes('.'))
    const call = (owner ? owner + '.' : '') + fn
    lib.functions.push({
      id: name + '#' + call, name: call, lib: name, imported: owner || fn,
      signature: call + '(' + (params.length ? params.map((p) => p.name + ': ' + (p.type || 'any')).join(', ') : args) + ')' + (doc.returns ? ': ' + doc.returns : ''),
      summary: doc.summary, description: doc.description, params: doc.params, returns: doc.returns, returnsDoc: doc.returnsDoc, error: '',
      example: 'import { ' + (owner || fn) + ' } from "' + name + '";' + (doc.example.length ? '\n' + doc.example.join('\n') : ''),
    })
  }
  // Objects with functions inside: `export const ptz = { ... }`, or `const checks = { ... }` that is
  // exported under another name further down.
  const exported = new Map()
  for (const line of lines) {
    const m = /^export const (\w+) = (\w+);/.exec(line)
    if (m) exported.set(m[2], m[1])
  }
  let object = '' // the object the current line is inside of
  let comment = null // the lines of the JSDoc comment that just ended
  let open = null // the lines of a JSDoc comment that is still open
  for (const line of lines) {
    if (open) {
      const end = line.indexOf('*/')
      if (end < 0) open.push(line.replace(/^\s*\* ?/, ''))
      else { comment = open; open = null }
      continue
    }
    const start = /^\s*\/\*\*(.*)$/.exec(line)
    if (start) {
      const rest = start[1]
      if (rest.includes('*/')) comment = [rest.slice(0, rest.indexOf('*/')).trim()]
      else open = rest.trim() ? [rest.trim()] : []
      continue
    }
    if (!line.trim()) continue
    const obj = /^(export )?const (\w+) = \{$/.exec(line)
    if (obj) object = obj[1] ? obj[2] : exported.get(obj[2]) || ''
    else if (/^\};?$/.test(line)) object = ''
    else if (comment) {
      const fn = /^export (?:async )?function (\w+)\s*\(([^)]*)\)/.exec(line)
      const member = object && /^ {2}(?:async )?(\w+)\s*\(([^)]*)\)\s*\{/.exec(line)
      if (fn) add('', fn[1], fn[2], jsdoc(comment))
      else if (member) add(object, member[1], member[2], jsdoc(comment))
    }
    comment = null
  }
  return lib
}

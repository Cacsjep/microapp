// The Inputs panel: the inputs a script declares with inputs({ ... }) from "std/inputs", as fields.
// The fields are read from the source of the script, without running it, and checked with the same
// rules the script uses on the camera (stdlib/inputs.js). The values are saved on the camera for each file.
import { check, initial, problem } from '../../stdlib/inputs.js'

const PLAIN = 'Write plain values inside inputs( ... ): text, numbers, true, false and lists, so the fields can be read without running the script'

// Where the argument of the first call of inputs( starts, or -1. Comments and texts are skipped.
function findCall(source) {
  for (let i = 0; i < source.length; i++) {
    const c = source[i]
    if (c === '/' && source[i + 1] === '/') { i = source.indexOf('\n', i); if (i < 0) return -1 }
    else if (c === '/' && source[i + 1] === '*') { i = source.indexOf('*/', i + 2); if (i < 0) return -1; i++ }
    else if (c === '"' || c === "'" || c === '`') { for (i++; i < source.length && source[i] !== c; i++) if (source[i] === '\\') i++ }
    else if (c === 'i' && source.startsWith('inputs', i) && !/[\w$.]/.test(source[i - 1] || ' ')) {
      const m = /^inputs\s*\(/.exec(source.slice(i, i + 40))
      if (m && !/function\s*$/.test(source.slice(Math.max(0, i - 12), i))) return i + m[0].length
      i += 5
    }
  }
  return -1
}

// The inputs a script declares: null when it has none, otherwise { spec } or { error, line }.
export function declared(source) {
  let i = findCall(source)
  if (i < 0) return null
  const fail = (what) => { throw Object.assign(new Error(what || PLAIN), { at: i }) }
  const skip = () => {
    for (;;) {
      if (/\s/.test(source[i] || '')) i++
      else if (source.startsWith('//', i)) { const n = source.indexOf('\n', i); i = n < 0 ? source.length : n }
      else if (source.startsWith('/*', i)) { const n = source.indexOf('*/', i + 2); i = n < 0 ? source.length : n + 2 }
      else return
    }
  }
  const text = () => {
    const quote = source[i++]
    let out = ''
    for (; i < source.length && source[i] !== quote; i++) {
      let c = source[i]
      if (c === '\n' && quote !== '`') fail('A text is not closed')
      if (quote === '`' && c === '$' && source[i + 1] === '{') fail()
      if (c === '\\') {
        c = source[++i]
        if (c === 'n') c = '\n'
        else if (c === 't') c = '\t'
        else if (c === 'u' && /^[0-9a-fA-F]{4}$/.test(source.slice(i + 1, i + 5))) { c = String.fromCharCode(parseInt(source.slice(i + 1, i + 5), 16)); i += 4 }
      }
      out += c
    }
    if (i >= source.length) fail('A text is not closed')
    i++
    return out
  }
  const value = () => {
    skip()
    const c = source[i]
    if (c === '{') {
      i++
      const out = {}
      for (;;) {
        skip()
        if (source[i] === '}') { i++; return out }
        let key
        if (source[i] === '"' || source[i] === "'") key = text()
        else {
          const m = /^[A-Za-z_$][\w$]*/.exec(source.slice(i, i + 80))
          if (!m) fail()
          key = m[0]
          i += key.length
        }
        skip()
        if (source[i] !== ':') fail()
        i++
        out[key] = value()
        skip()
        if (source[i] === ',') i++
        else if (source[i] !== '}') fail()
      }
    }
    if (c === '[') {
      i++
      const out = []
      for (;;) {
        skip()
        if (source[i] === ']') { i++; return out }
        out.push(value())
        skip()
        if (source[i] === ',') i++
        else if (source[i] !== ']') fail()
      }
    }
    if (c === '"' || c === "'" || c === '`') return text()
    const m = /^(?:true|false|null|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)(?![\w$.])/.exec(source.slice(i, i + 40))
    if (!m) fail()
    i += m[0].length
    return m[0] === 'true' ? true : m[0] === 'false' ? false : m[0] === 'null' ? null : Number(m[0])
  }
  try {
    const spec = value()
    skip()
    if (source[i] !== ')') fail()
    const wrong = problem(spec)
    if (wrong) return { error: wrong, line: 0 }
    return { spec }
  } catch (e) {
    return { error: e.message, line: source.slice(0, e.at ?? i).split('\n').length }
  }
}

const CHEVRON = '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24"><path fill="currentColor" d="M7.41,8.58L12,13.17L16.59,8.58L18,10L12,16L6,10L7.41,8.58Z"/></svg>'
const CORNERS = ['top left', 'top right', 'bottom left', 'bottom right']
const optionsOf = (input) => (input.type === 'corner' ? CORNERS : input.options)
function optionLabel(input, value) {
  const o = optionsOf(input).find((x) => (typeof x === 'string' ? x : x.value) === value)
  return o === undefined ? value : typeof o === 'string' ? o : o.label
}
// What a field shows for a value, and the value for what a field holds.
const shown = (input, value) => (input.type === 'int' || input.type === 'float' ? String(value) : value)
function typed(input, el) {
  if (input.type === 'bool') return el.getAttribute('aria-checked') === 'true'
  if (input.type === 'select' || input.type === 'corner') return el.dataset.value
  if (input.type === 'int' || input.type === 'float') return el.value.trim() === '' ? NaN : Number(el.value.trim().replace(',', '.'))
  return el.value
}

/**
 * The panel. `root` is the element it fills; `esc` escapes text for HTML; `load(path)` resolves to the saved
 * values of a file; `save(path, values)` resolves to '' or a sentence that says why it failed;
 * `restart(path)` starts a background script again. `shapes(list)` is told the lines and areas to draw over
 * the live view ([{ name, label, type, points, color }]), `reveal()` opens the live view.
 */
export function createInputs({ root, esc, load, save, restart, shapes, reveal }) {
  let path = null // the script whose inputs are shown
  let key = '' // what is rendered, to render again only after a change
  let spec = null
  let saved = {} // the values on the camera: only those that differ from the default
  let values = {} // the value of every input as the panel has it
  let running = false
  let timer = 0
  let asked = 0

  const note = (html) => '<p class="hint">' + html + '</p>'
  const model = '<pre class="code">import { inputs } from "std/inputs";\n\nconst settings = inputs({\n  minutes: { type: "int", label: "Refresh",\n    default: 15, min: 1, unit: "min" },\n  widget: { type: "bool", label: "Show the widget",\n    default: true },\n});</pre>'

  function field(name, input) {
    const id = 'in-' + name
    const value = values[name]
    const label = esc(input.label || name)
    const help = input.help ? '<p class="inp-help">' + esc(input.help) + '</p>' : ''
    const err = '<p class="inp-err" hidden></p>'
    const open = '<div class="inp ' + input.type + '" data-name="' + esc(name) + '">'
    if (input.type === 'bool') {
      return open + '<div class="inp-line"><span class="inp-label" id="' + esc(id) + '-l">' + label + '</span><button class="switch" role="switch" id="' + esc(id) + '" aria-labelledby="' + esc(id) + '-l" aria-checked="' + value + '"><i></i></button></div>' + help + err + '</div>'
    }
    if (input.type === 'line' || input.type === 'area') {
      return open + '<div class="inp-line"><span class="inp-label"><i class="inp-dot" style="background:' + colorOf(name) + '"></i>' + label + '</span><button type="button" class="pill small inp-draw">Show in the live view</button></div>'
        + '<p class="inp-help">' + (input.type === 'line' ? 'Drag its ends in the live view. The arrow shows the side that counts as direction 1.' : 'Drag its corners in the live view. A double click on the edge adds a corner, on a corner removes it.') + (input.help ? ' ' + esc(input.help) : '') + '</p>' + err + '</div>'
    }
    let control
    if (input.type === 'select' || input.type === 'corner') {
      // Our own list instead of the browser's, which cannot be styled.
      control = '<button type="button" class="pick" id="' + esc(id) + '" aria-haspopup="listbox" aria-expanded="false" data-value="' + esc(value) + '"><span>' + esc(optionLabel(input, value)) + '</span>' + CHEVRON + '</button>'
    } else if (input.type === 'color') {
      control = '<span class="inp-color"><input type="color" aria-label="' + label + '" value="' + esc(String(value).slice(0, 7)) + '"><input id="' + esc(id) + '" type="text" class="mono" spellcheck="false" maxlength="' + (input.alpha ? 9 : 7) + '" value="' + esc(value) + '"></span>'
    } else if (input.type === 'int' || input.type === 'float') {
      control = '<span class="inp-num"><input id="' + esc(id) + '" type="text" inputmode="' + (input.type === 'int' ? 'numeric' : 'decimal') + '" autocomplete="off" value="' + esc(shown(input, value)) + '">' + (input.unit ? '<span class="unit">' + esc(input.unit) + '</span>' : '') + '</span>'
    } else {
      const type = input.type === 'password' ? 'password' : 'text'
      control = '<input id="' + esc(id) + '" type="' + type + '" spellcheck="false" autocomplete="' + (type === 'password' ? 'new-password' : 'off') + '" value="' + esc(value) + '"' + (input.type === 'url' ? ' placeholder="https://"' : input.type === 'time' ? ' placeholder="HH:mm" maxlength="5" inputmode="numeric"' : '') + '>'
    }
    return open + '<label class="inp-label" for="' + esc(id) + '">' + label + '</label>' + control + help + err + '</div>'
  }

  // The lines and areas of the script, each with its own colour, for the layer over the live view.
  const SHAPE_COLORS = ['#ffcc33', '#64d2ff', '#30d158', '#ff9f0a', '#bf5af2', '#ff6961']
  const shapeNames = () => (spec ? Object.keys(spec).filter((name) => spec[name].type === 'line' || spec[name].type === 'area') : [])
  const colorOf = (name) => SHAPE_COLORS[Math.max(0, shapeNames().indexOf(name)) % SHAPE_COLORS.length]
  function tell() {
    if (shapes) shapes(shapeNames().map((name) => ({ name, label: spec[name].label || name, type: spec[name].type, points: values[name], color: colorOf(name) })))
  }
  function render() {
    closeMenu(false)
    tell()
    if (!path) { root.innerHTML = note('Open a script to see its inputs.'); return }
    if (!spec) return
    let html = ''
    let group
    for (const [name, input] of Object.entries(spec)) {
      if ((input.group || '') !== (group || '')) { group = input.group; if (group) html += '<h3 class="cap">' + esc(group) + '</h3>' }
      html += field(name, input)
    }
    if (!html) html = note('This script declares no inputs yet.')
    html += '<div class="inp-foot"><p class="hint" id="inputsNote"></p><div class="head"><button class="pill small" id="inputsReset">Reset to defaults</button><button class="pill small" id="inputsRestart" hidden>Restart the script</button></div></div>'
    root.innerHTML = html
    foot()
  }
  function foot(problemText) {
    const el = root.querySelector('#inputsNote')
    if (!el) return
    el.classList.toggle('warn', !!problemText)
    el.textContent = problemText || (running ? 'Saved on the camera. The running script still uses the old values: restart it to apply them.' : 'Saved on the camera. They apply the next time the script starts.')
    root.querySelector('#inputsRestart').hidden = !running
    root.querySelector('#inputsReset').disabled = Object.keys(saved).length === 0
  }

  // Every input gets its saved value when that is still allowed, otherwise its default.
  function fill() {
    values = {}
    for (const [name, input] of Object.entries(spec)) values[name] = Object.hasOwn(saved, name) && !check(input, saved[name]) ? saved[name] : initial(input)
  }
  function store() {
    clearTimeout(timer)
    timer = setTimeout(async () => {
      const file = path
      const next = {}
      for (const [name, input] of Object.entries(spec)) if (JSON.stringify(values[name]) !== JSON.stringify(initial(input))) next[name] = values[name]
      const failed = await save(file, next)
      if (file !== path) return
      if (!failed) saved = next
      foot(failed ? 'Not saved: ' + failed : '')
    }, 400)
  }

  function changed(el) {
    const box = el.closest('.inp')
    const input = box && spec && spec[box.dataset.name]
    if (!input) return
    // The picker and the text of a colour are one field: the picker keeps the opacity that was typed.
    const main = box.querySelector('#' + CSS.escape('in-' + box.dataset.name))
    if (el.type === 'color') main.value = el.value + (input.alpha ? main.value.slice(7, 9) : '')
    const value = typed(input, main)
    const wrong = check(input, value)
    const err = box.querySelector('.inp-err')
    err.hidden = !wrong
    err.textContent = wrong ? 'It ' + wrong + '.' : ''
    box.classList.toggle('bad', !!wrong)
    if (wrong) return
    if (input.type === 'color' && el.type !== 'color') box.querySelector('input[type=color]').value = value.slice(0, 7)
    values[box.dataset.name] = value
    store()
  }
  root.addEventListener('input', (e) => changed(e.target))
  // The list of a select: a small sheet under its button, in the family of the editor's menus.
  let menu = null
  function closeMenu(focus) {
    if (!menu) return
    menu.el.remove()
    menu.button.setAttribute('aria-expanded', 'false')
    if (focus) menu.button.focus()
    menu = null
  }
  function openMenu(button) {
    const input = spec && spec[button.closest('.inp').dataset.name]
    if (!input) return
    const el = document.createElement('div')
    el.className = 'menu'
    el.setAttribute('role', 'listbox')
    el.innerHTML = optionsOf(input).map((o) => {
      const v = typeof o === 'string' ? o : o.value
      return '<button type="button" role="option" aria-selected="' + (v === button.dataset.value) + '" data-value="' + esc(v) + '">' + esc(typeof o === 'string' ? o : o.label) + '</button>'
    }).join('')
    document.body.appendChild(el)
    const box = button.getBoundingClientRect()
    el.style.minWidth = box.width + 'px'
    const below = window.innerHeight - box.bottom - 8
    const up = el.offsetHeight > below && box.top > below
    el.style.maxHeight = Math.max(80, (up ? box.top : below) - 8) + 'px'
    el.style.left = Math.max(8, Math.min(box.left, window.innerWidth - el.offsetWidth - 8)) + 'px'
    el.style.top = (up ? Math.max(8, box.top - el.offsetHeight - 4) : box.bottom + 4) + 'px'
    button.setAttribute('aria-expanded', 'true')
    menu = { el, button }
    ;(el.querySelector('[aria-selected=true]') || el.firstChild).focus()
    el.addEventListener('click', (e) => {
      const option = e.target.closest('[role=option]')
      if (!option) return
      button.dataset.value = option.dataset.value
      button.firstChild.textContent = option.textContent
      closeMenu(true)
      changed(button)
    })
    el.addEventListener('keydown', (e) => {
      const options = [...el.children]
      const at = options.indexOf(document.activeElement)
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); options[(at + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length].focus() }
      else if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); closeMenu(true) }
    })
  }
  document.addEventListener('pointerdown', (e) => { if (menu && !menu.el.contains(e.target) && !menu.button.contains(e.target)) closeMenu(false) }, true)
  window.addEventListener('resize', () => closeMenu(false))
  root.closest('.scroll')?.addEventListener('scroll', () => closeMenu(false))
  root.addEventListener('click', async (e) => {
    if (e.target.closest('.inp-draw')) { if (reveal) reveal(); return }
    const pick = e.target.closest('.pick')
    if (pick) { if (menu && menu.button === pick) closeMenu(false); else { closeMenu(false); openMenu(pick) } return }
    const sw = e.target.closest('.switch')
    if (sw) { sw.setAttribute('aria-checked', String(sw.getAttribute('aria-checked') !== 'true')); changed(sw); return }
    if (e.target.closest('#inputsReset')) {
      clearTimeout(timer)
      const failed = await save(path, {})
      if (!failed) { saved = {}; fill(); render() }
      else foot('Not reset: ' + failed)
    } else if (e.target.closest('#inputsRestart')) restart(path)
  })

  return {
    // Shows the inputs of a script. Call it when a file is opened and when its text changes.
    async update(file, source) {
      const found = file ? declared(source) : null
      const next = JSON.stringify([file, found])
      if (next === key) return
      const other = file !== path
      key = next
      path = file
      spec = found && found.spec ? found.spec : null
      if (other) { clearTimeout(timer); saved = {} }
      if (!spec) tell()
      if (!file) { render(); return }
      if (!found) { root.innerHTML = note('This script has no inputs. Declare them with <code>inputs</code> from <code>std/inputs</code> and they appear here as fields:') + model; return }
      if (found.error) { root.innerHTML = note((found.line ? 'Line ' + found.line + ': ' : '') + esc(found.error) + '.'); root.firstChild.classList.add('warn'); return }
      if (other) {
        const mine = ++asked
        root.innerHTML = note('Loading…')
        const got = await load(file)
        if (mine !== asked || path !== file) return
        saved = got || {}
      }
      fill()
      render()
    },
    // A line or an area was dragged in the live view.
    setShape(name, points) {
      const input = spec && spec[name]
      if (!input || check(input, points)) return
      values[name] = points
      store()
    },
    // The panel was closed: nothing is drawn over the live view.
    hide() { key = ''; if (shapes) shapes([]) },
    // Whether the shown script runs in the background right now.
    running(on) { if (on !== running) { running = on; foot() } },
  }
}

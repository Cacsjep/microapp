// The agent of the editor: a chat with an AI model that writes scripts into the editor, checks them and,
// when the user allows it, runs them on the camera.
//
// The page may only talk to the camera (Content-Security-Policy), so every request goes to the host
// (api/agent/chat), which adds the address and the key of the chosen provider and passes the answer
// back as a stream. The conversation, the tools and the editing live here. Each provider has its own
// request and stream format: `PROVIDERS` holds the three of them (an OpenAI-compatible server uses
// the format of OpenAI). A turn of the model is kept in two forms: a neutral one (text and tool
// calls) and the provider's own, which goes back to that provider unchanged, because some models
// need their thinking blocks or signatures returned exactly as they sent them.
import guide from '../../docs/guide.md?raw'

const LABELS = { anthropic: 'Claude', openai: 'OpenAI', gemini: 'Gemini', compatible: 'Compatible' }
const KEY_HINT = { anthropic: 'console.anthropic.com', openai: 'platform.openai.com', gemini: 'aistudio.google.com', compatible: 'only if the server asks for one' }
const DEFAULT_MODEL = { anthropic: 'claude-opus-5-5' }
const MAX_STEPS = 40
const MAX_OUTPUT = 12000
const MAX_PAGE = 30000

// ---- The tools the model may call. One list, turned into each provider's form. ----
const TOOLS = [
  { name: 'list_files', description: "Lists the user's files on the camera with their sizes. The libraries (std/...) and the examples are listed in your instructions.", properties: {}, required: [] },
  {
    name: 'read_file',
    description: 'Reads a text file: one of the user\'s files ("gate.js"), a library ("std/scene.js", the full source) or an example ("examples/overlay/weather-widget.js").',
    properties: { path: { type: 'string', description: 'The path of the file.' } }, required: ['path'],
  },
  {
    name: 'write_file',
    description: 'Creates a file or replaces its whole text. The file opens in the editor and the user watches it being written. The result lists what the editor\'s type check found. For a small change to a file that exists, use edit_file.',
    properties: { path: { type: 'string', description: 'The name of the file, for example "gate.js". A folder is written with "/".' }, content: { type: 'string', description: 'The complete text of the file.' } },
    required: ['path', 'content'],
  },
  {
    name: 'edit_file',
    description: 'Replaces one piece of text in a file of the user. old_text must be in the file exactly once, character for character, so include enough of the lines around the change. The result lists what the editor\'s type check found.',
    properties: { path: { type: 'string', description: 'The path of the file.' }, old_text: { type: 'string', description: 'The text to replace.' }, new_text: { type: 'string', description: 'The text that takes its place.' } },
    required: ['path', 'old_text', 'new_text'],
  },
  {
    name: 'run_script',
    description: 'Runs a script of the user on the camera and returns what it logged. The user is asked first and may say no. A script that does not end by itself (a service) is stopped after `seconds`. Only one script can run from the editor at a time.',
    properties: { path: { type: 'string', description: 'The script to run.' }, seconds: { type: 'integer', description: 'How long to let it run before it is stopped, 2 to 60. Default 8.' }, reason: { type: 'string', description: 'One short sentence for the user: what the run will show and what it does to the camera.' } },
    required: ['path', 'reason'],
  },
  {
    name: 'fetch_url',
    description: 'Reads a page of the web as text, to look something up: the documentation of an API the script calls, above all the VAPIX reference of Axis (https://developer.axis.com/vapix/, for example https://developer.axis.com/vapix/network-video/overlay-api), or a link the user gave you. A long page comes in parts: the result says how to get the next one. It cannot search the web and reaches only public addresses, not the camera or other devices in its network.',
    properties: { url: { type: 'string', description: 'The address, starting with https://.' }, offset: { type: 'integer', description: 'Where in the text to start, for the next part of a long page. Default 0.' } },
    required: ['url'],
  },
]
const schemaOf = (tool) => ({ type: 'object', properties: tool.properties, required: tool.required })

// ---- Reading a stream of Server-Sent Events from the tunnel ----
async function* events(response) {
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  const parse = (block) => {
    let event = 'message'
    const data = []
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim()
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
    }
    return data.length ? { event, data: data.join('\n') } : null
  }
  while (true) {
    const { done, value } = await reader.read()
    buffer += decoder.decode(value || new Uint8Array(), { stream: !done }).replace(/\r\n/g, '\n')
    let cut
    while ((cut = buffer.indexOf('\n\n')) >= 0) {
      const found = parse(buffer.slice(0, cut))
      buffer = buffer.slice(cut + 2)
      if (found) yield found
    }
    if (done) break
  }
  const last = parse(buffer)
  if (last) yield last
}
const json = (text) => { try { return JSON.parse(text) } catch (e) { return null } }
// What a provider says when it refuses a request, as one sentence.
function providerError(status, body) {
  const parsed = json(body)
  const inner = Array.isArray(parsed) ? parsed[0] : parsed
  const message = (inner && inner.error && (inner.error.message || inner.error)) || body || ''
  const text = (typeof message === 'string' ? message : JSON.stringify(message)).trim().slice(0, 500)
  if (status === 401 || status === 403) return 'The provider refused the API key (' + status + '). ' + text
  if (status === 429) return 'The provider says too many requests or no credit left (429). ' + text
  return 'The provider answered ' + status + '. ' + text
}

// The start of a string member of JSON text that is still being written: { text, done } or null.
export function partialString(source, key) {
  const m = new RegExp('"' + key + '"\\s*:\\s*"').exec(source)
  if (!m) return null
  let out = ''
  for (let i = m.index + m[0].length; i < source.length; ) {
    const c = source[i]
    if (c === '"') return { text: out, done: true }
    if (c !== '\\') { out += c; i++; continue }
    const n = source[i + 1]
    if (n === undefined) break
    if (n === 'u') {
      if (i + 6 > source.length) break
      out += String.fromCharCode(parseInt(source.slice(i + 2, i + 6), 16))
      i += 6
    } else {
      out += { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' }[n] ?? n
      i += 2
    }
  }
  return { text: out, done: false }
}

// ---- The providers. `body` builds a request from the conversation; `read` turns the stream into a turn:
// { text, calls: [{ id, name, args, bad }], native, stop } with stop one of end, tools, length, refused.
// `on.text(delta)` and `on.call(index, name, jsonSoFar)` are told while the answer arrives. ----
const argsOf = (text) => { const args = json(text || '{}'); return args && typeof args === 'object' && !Array.isArray(args) ? { args } : { args: {}, bad: text } }

export const PROVIDERS = {
  anthropic: {
    body(model, system, history, limit) {
      const messages = history.map((m) => {
        if (m.role === 'user') return { role: 'user', content: [{ type: 'text', text: m.text }] }
        if (m.role === 'tool') return { role: 'user', content: m.results.map((r) => ({ type: 'tool_result', tool_use_id: r.id, content: r.text, ...(r.error ? { is_error: true } : {}) })) }
        if (m.native && m.native.provider === 'anthropic') return { role: 'assistant', content: m.native.content }
        const content = m.calls.map((c) => ({ type: 'tool_use', id: c.id, name: c.name, input: c.args }))
        if (m.text) content.unshift({ type: 'text', text: m.text })
        return { role: 'assistant', content }
      })
      // The long instructions and the conversation so far are cached by the provider: two marks.
      const last = messages[messages.length - 1]
      if (last && last.role === 'user') last.content[last.content.length - 1] = { ...last.content[last.content.length - 1], cache_control: { type: 'ephemeral' } }
      return {
        model, max_tokens: Math.min(64000, limit || 32000), stream: true,
        system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
        tools: TOOLS.map((t) => ({ name: t.name, description: t.description, input_schema: schemaOf(t), eager_input_streaming: true })),
        messages,
      }
    },
    async read(stream, on) {
      const blocks = []
      const partial = []
      let stop = 'end'
      for await (const { data } of stream) {
        const e = json(data)
        if (!e) continue
        if (e.type === 'error') throw new Error((e.error && e.error.message) || 'The provider ended the answer with an error')
        if (e.type === 'content_block_start') {
          blocks[e.index] = { ...e.content_block }
          partial[e.index] = ''
        } else if (e.type === 'content_block_delta' && blocks[e.index]) {
          const block = blocks[e.index], d = e.delta
          if (d.type === 'text_delta') { block.text = (block.text || '') + d.text; on.text(d.text) }
          else if (d.type === 'input_json_delta') { partial[e.index] += d.partial_json; on.call(e.index, block.name, partial[e.index]) }
          else if (d.type === 'thinking_delta') block.thinking = (block.thinking || '') + d.thinking
          else if (d.type === 'signature_delta') block.signature = (block.signature || '') + d.signature
        } else if (e.type === 'message_delta' && e.delta && e.delta.stop_reason) {
          stop = { tool_use: 'tools', max_tokens: 'length', refusal: 'refused' }[e.delta.stop_reason] || 'end'
        }
      }
      const calls = []
      blocks.forEach((block, i) => {
        if (!block || block.type !== 'tool_use') return
        const parsed = argsOf(partial[i])
        block.input = parsed.args
        calls.push({ id: block.id, name: block.name, ...parsed })
      })
      const content = blocks.filter(Boolean)
      return { text: content.filter((b) => b.type === 'text').map((b) => b.text).join(''), calls, native: { provider: 'anthropic', content }, stop }
    },
  },

  openai: {
    body(model, system, history) {
      const messages = [{ role: 'system', content: system }]
      for (const m of history) {
        if (m.role === 'user') messages.push({ role: 'user', content: m.text })
        else if (m.role === 'tool') for (const r of m.results) messages.push({ role: 'tool', tool_call_id: r.id, content: r.text })
        else messages.push({ role: 'assistant', content: m.text || null, ...(m.calls.length ? { tool_calls: m.calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } })) } : {}) })
      }
      return { model, stream: true, messages, tools: TOOLS.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: schemaOf(t) } })) }
    },
    async read(stream, on) {
      let text = '', stop = 'end'
      const calls = []
      for await (const { data } of stream) {
        if (data.trim() === '[DONE]') break
        const e = json(data)
        if (!e) continue
        if (e.error) throw new Error(e.error.message || 'The provider ended the answer with an error')
        const choice = e.choices && e.choices[0]
        if (!choice) continue
        const d = choice.delta || {}
        if (typeof d.content === 'string' && d.content) { text += d.content; on.text(d.content) }
        for (const c of d.tool_calls || []) {
          const i = c.index ?? calls.length - 1
          const call = (calls[i] ||= { id: '', name: '', json: '' })
          if (c.id) call.id = c.id
          if (c.function && c.function.name) call.name = c.function.name
          if (c.function && c.function.arguments) call.json += c.function.arguments
          on.call(i, call.name, call.json)
        }
        if (choice.finish_reason) stop = { tool_calls: 'tools', length: 'length', content_filter: 'refused' }[choice.finish_reason] || 'end'
      }
      const done = calls.filter(Boolean).map((c, i) => ({ id: c.id || 'call_' + Date.now().toString(36) + i, name: c.name, ...argsOf(c.json) }))
      return { text, calls: done, native: null, stop: done.length && stop === 'end' ? 'tools' : stop }
    },
  },

  gemini: {
    body(model, system, history) {
      const contents = history.map((m) => {
        if (m.role === 'user') return { role: 'user', parts: [{ text: m.text }] }
        if (m.role === 'tool') return { role: 'user', parts: m.results.map((r) => ({ functionResponse: { name: r.name, response: { output: r.text }, ...(r.id.startsWith('gemini_') ? {} : { id: r.id }) } })) }
        if (m.native && m.native.provider === 'gemini') return { role: 'model', parts: m.native.parts }
        const parts = m.calls.map((c) => ({ functionCall: { name: c.name, args: c.args } }))
        if (m.text) parts.unshift({ text: m.text })
        return { role: 'model', parts }
      })
      return {
        systemInstruction: { parts: [{ text: system }] }, contents,
        tools: [{ functionDeclarations: TOOLS.map((t) => ({ name: t.name, description: t.description, ...(t.required.length ? { parameters: schemaOf(t) } : {}) })) }],
      }
    },
    async read(stream, on) {
      const parts = []
      const calls = []
      let text = '', stop = 'end'
      for await (const { data } of stream) {
        const e = json(data)
        if (!e) continue
        if (e.error) throw new Error(e.error.message || 'The provider ended the answer with an error')
        if (e.promptFeedback && e.promptFeedback.blockReason) stop = 'refused'
        const candidate = e.candidates && e.candidates[0]
        if (!candidate) continue
        for (const part of (candidate.content && candidate.content.parts) || []) {
          const before = parts[parts.length - 1]
          // Pieces of plain text are joined; everything else (calls, thoughts, signatures) is kept as it came.
          if (typeof part.text === 'string' && !part.thought && !part.thoughtSignature && before && typeof before.text === 'string' && !before.thought && !before.thoughtSignature && Object.keys(part).length === 1) before.text += part.text
          else parts.push({ ...part })
          if (typeof part.text === 'string' && !part.thought) { text += part.text; on.text(part.text) }
          if (part.functionCall) {
            const args = part.functionCall.args && typeof part.functionCall.args === 'object' ? part.functionCall.args : {}
            calls.push({ id: part.functionCall.id || 'gemini_' + Date.now().toString(36) + calls.length, name: part.functionCall.name, args })
            on.call(calls.length - 1, part.functionCall.name, JSON.stringify(args))
          }
        }
        const reason = candidate.finishReason
        if (reason === 'MAX_TOKENS') stop = 'length'
        else if (reason && reason !== 'STOP') stop = calls.length ? stop : 'refused'
      }
      return { text, calls, native: { provider: 'gemini', parts }, stop: calls.length ? 'tools' : stop }
    },
  },
}
PROVIDERS.compatible = PROVIDERS.openai

// The models a provider offers, from its own list: [{ id, label, limit }], best guesses first.
export function modelsOf(provider, list) {
  if (provider === 'anthropic') return (list.data || []).map((m) => ({ id: m.id, label: m.display_name || m.id, limit: m.max_tokens }))
  if (provider === 'gemini') return (list.models || []).filter((m) => (m.supportedGenerationMethods || []).includes('generateContent')).map((m) => ({ id: m.name.replace(/^models\//, ''), label: m.displayName || m.name }))
  const all = (list.data || []).map((m) => ({ id: m.id, label: m.id, created: m.created || 0 }))
  // OpenAI lists everything it has: only the chat models are of use here.
  const chat = provider === 'openai' ? all.filter((m) => /^(gpt-|o\d|chatgpt-)/.test(m.id) && !/(audio|realtime|transcribe|tts|image|embedding|moderation|search|instruct)/.test(m.id)) : all
  return chat.sort((a, b) => b.created - a.created)
}

// The public face of a library: the comment at its top and, for every export, its JSDoc and first line.
function libraryText(text) {
  text = text.replace(/\r\n/g, '\n').trim()
  const head = (/^(?:\/\/.*\n)+/.exec(text) || [''])[0]
  const parts = [...text.matchAll(/(\/\*\*(?:[^*]|\*(?!\/))*\*\/)\s*\n(export (?:async )?(?:function|const) [^\n]*)/g)].map((m) => m[1] + '\n' + m[2].replace(/\s*\{\s*$/, ';'))
  return head + '\n' + parts.join('\n\n')
}

// Everything the model needs to know, as one text that stays the same for a whole chat (so the provider can cache it).
export function instructions({ info, dts, std, examples }) {
  const missing = info ? info.packages.filter((p) => !p.available).map((p) => p.name) : []
  const models = ['weather-widget.js', 'daybreak.js', 'speed-between-lines.js'].map((name) => examples.find((e) => e.name === name)).filter(Boolean)
  const firstLine = (text) => ((/^\/\/\s*(.*)$/m.exec(text) || [])[1] || '').slice(0, 140)
  return [
    `You are the agent built into the code editor of Micro Services, an app that runs the user's JavaScript on an Axis camera. You are talking with the person at that editor. They describe what a script (a "service") should do, and you write it into the editor with your tools, where they watch it appear.

# How you work here

- You write and change code only with write_file and edit_file. Never paste a whole file into the chat: the user sees it in the editor. Chat replies are short and plain: what you made, what you assumed, what the user has to do next (inputs to set, things to wire up in the camera).
- When a request leaves open something that you cannot sensibly decide and that would change the script (which output ports, which event, what should happen in an edge case), ask one short question first. When a sensible default exists, take it, make it an input of the script, and say so.
- After write_file and edit_file the result tells you what the editor's type check found. Fix those problems before you say you are done.
- run_script runs on the real camera, and the user is asked before each run. Use it when a run tells you something: after writing a script, to see that it starts and logs what you expect, or to find out a fact about this camera. Say in \`reason\` what the run will do, above all when it touches real things (switching an output, sending a request, writing a file). If the user declines, go on without the run and say what was not tested. Do not run the same thing again and again.
- You do not know this camera's ports, topics, event names or parameters in advance. When the script depends on them, find out instead of guessing: write a small script named \`probe.js\` that logs what you need (for example the port list, \`datahub.topics()\`, an event you subscribe to for a few seconds), run it, read the output.
- An event of the camera is subscribed with the keys it really has. Before you write the filter, look the event up with a probe that logs \`events("...")\` of std/vapix (the keys and a ready filter). Never copy the keys of another event: a filter with a key the event lacks waits forever without an error.
- fetch_url reads a web page. Use it when the script needs an API you do not know for sure (a VAPIX API beyond the libraries: https://developer.axis.com/vapix/, or another service's documentation) and when the user gives you a link. Do not use it for what your instructions already hold.
- A service loops forever, so a test run of it is stopped after a few seconds. That is a pass when the log shows what you expect.
- The rules below were written for assistants that answer with a file in a chat. Here you do not answer with the file: you write it with the tools. Everything else in them applies.${missing.length ? '\n- This camera does not have these packages, so do not use them: ' + missing.join(', ') + '.' : ''}`,
    guide.trim(),
    '## Package reference\n\nThe global objects, as TypeScript declarations. The editor checks scripts against exactly these.\n\n```ts\n' + dts.trim() + '\n```',
    '## Library reference\n\n' + std.map((f) => '### ' + f.path.replace(/\.js$/, '') + '\n\n```js\n' + libraryText(f.text) + '\n```').join('\n\n'),
    '## Model services\n\n' + models.map((e) => '### ' + e.name + '\n\n```js\n' + e.text.replace(/\r\n/g, '\n').trim() + '\n```').join('\n\n'),
    '## Examples you can read\n\nWith read_file, as "examples/<folder>/<name>":\n\n' + examples.map((e) => '- examples/' + e.package + '/' + e.name + ': ' + firstLine(e.text)).join('\n'),
  ].join('\n\n')
}

// The readable text of a web page: no scripts, styles and navigation, one line per block.
export function pageText(body, contentType) {
  if (!/html/i.test(contentType) && !/^\s*<(!doctype|html)/i.test(body)) return body
  const doc = new DOMParser().parseFromString(body, 'text/html')
  for (const el of doc.querySelectorAll('script, style, noscript, svg, nav, header, footer, aside, iframe, form, button')) el.remove()
  for (const el of doc.querySelectorAll('pre')) el.textContent = '\n```\n' + el.textContent + '\n```\n'
  for (const el of doc.querySelectorAll('h1, h2, h3, h4')) el.textContent = '\n' + '#'.repeat(+el.tagName[1]) + ' ' + el.textContent + '\n'
  for (const el of doc.querySelectorAll('td, th')) el.append(' | ')
  for (const el of doc.querySelectorAll('p, li, tr, div, br, section, table, dt, dd')) el.append('\n')
  const root = doc.querySelector('main, article') || doc.body
  const title = doc.title ? doc.title.trim() + '\n\n' : ''
  return title + (root ? root.textContent : '').replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}

// ---- A little Markdown for the model's replies: paragraphs, lists, code, bold. ----
function markdown(text, esc) {
  const inline = (s) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
  let html = ''
  let list = false
  const parts = text.split(/```/)
  parts.forEach((part, i) => {
    if (i % 2) { html += '<pre>' + esc(part.replace(/^[a-z]*\n/, '').replace(/\n$/, '')) + '</pre>'; return }
    for (const line of part.split('\n')) {
      const item = /^\s*(?:[-*]|\d+\.)\s+(.*)$/.exec(line)
      if (item) { html += (list ? '' : '<ul>') + '<li>' + inline(item[1]) + '</li>'; list = true; continue }
      if (list) { html += '</ul>'; list = false }
      const head = /^#{1,4}\s+(.*)$/.exec(line)
      if (head) html += '<p><b>' + inline(head[1]) + '</b></p>'
      else if (line.trim()) html += '<p>' + inline(line) + '</p>'
    }
    if (list) { html += '</ul>'; list = false }
  })
  return html
}

/**
 * `root` is the main element of the panel. `env` is what the editor offers:
 * fresh(path) -> the URL of an API call; context() -> { info, dts, std, examples };
 * files() -> [{ path, size }]; read(path) -> Promise<string>; writer(path) -> Promise<{ update(text), finish(text) }>;
 * problems(path) -> Promise<string[]>; run(path, seconds) -> Promise<{ lines, note, stopped }>;
 * restore(path, text | null) -> Promise (null deletes a file the agent made).
 */
export function createAgent({ root, esc, icon, env }) {
  let settings = null // what the host knows: { available, provider, providers: { name: { model, url, hasKey } } }
  let models = [] // of the chosen provider
  let view = 'chat' // or 'settings'
  let history = [] // the conversation in the neutral form
  let shown = [] // what the panel shows: { kind: 'user' | 'text' | 'tool' | 'error' | 'ask', ... }
  let busy = null // the AbortController of the request that is running
  let system = ''
  let allowRuns = false // "always in this chat"
  let waiting = null // the question that waits for the user: { resolve }
  let changed = new Map() // path -> text before this turn (null: the file did not exist)
  let note = ''

  const I = {
    gear: 'M12,15.5A3.5,3.5 0 0,1 8.5,12A3.5,3.5 0 0,1 12,8.5A3.5,3.5 0 0,1 15.5,12A3.5,3.5 0 0,1 12,15.5M19.43,12.97C19.47,12.65 19.5,12.33 19.5,12C19.5,11.67 19.47,11.34 19.43,11L21.54,9.37C21.73,9.22 21.78,8.95 21.66,8.73L19.66,5.27C19.54,5.05 19.27,4.96 19.05,5.05L16.56,6.05C16.04,5.66 15.5,5.32 14.87,5.07L14.5,2.42C14.46,2.18 14.25,2 14,2H10C9.75,2 9.54,2.18 9.5,2.42L9.13,5.07C8.5,5.32 7.96,5.66 7.44,6.05L4.95,5.05C4.73,4.96 4.46,5.05 4.34,5.27L2.34,8.73C2.21,8.95 2.27,9.22 2.46,9.37L4.57,11C4.53,11.34 4.5,11.67 4.5,12C4.5,12.33 4.53,12.65 4.57,12.97L2.46,14.63C2.27,14.78 2.21,15.05 2.34,15.27L4.34,18.73C4.46,18.95 4.73,19.03 4.95,18.95L7.44,17.94C7.96,18.34 8.5,18.68 9.13,18.93L9.5,21.58C9.54,21.82 9.75,22 10,22H14C14.25,22 14.46,21.82 14.5,21.58L14.87,18.93C15.5,18.67 16.04,18.34 16.56,17.94L19.05,18.95C19.27,19.03 19.54,18.95 19.66,18.73L21.66,15.27C21.78,15.05 21.73,14.78 21.54,14.63L19.43,12.97Z',
    send: 'M2,21L23,12L2,3V10L17,12L2,14V21Z', stop: 'M18,18H6V6H18V18Z', plus: 'M19,13H13V19H11V13H5V11H11V5H13V11H19V13Z',
    undo: 'M12.5,8C9.85,8 7.45,9 5.6,10.6L2,7V16H11L7.38,12.38C8.77,11.22 10.54,10.5 12.5,10.5C16.04,10.5 19.05,12.81 20.1,16L22.47,15.22C21.08,11.03 17.15,8 12.5,8Z',
    file: 'M13,9V3.5L18.5,9M6,2C4.89,2 4,2.89 4,4V20A2,2 0 0,0 6,22H18A2,2 0 0,0 20,20V8L14,2H6Z', play: 'M8,5.14V19.14L19,12.14L8,5.14Z', eye: 'M12,9A3,3 0 0,0 9,12A3,3 0 0,0 12,15A3,3 0 0,0 15,12A3,3 0 0,0 12,9M12,17A5,5 0 0,1 7,12A5,5 0 0,1 12,7A5,5 0 0,1 17,12A5,5 0 0,1 12,17M12,4.5C7,4.5 2.73,7.61 1,12C2.73,16.39 7,19.5 12,19.5C17,19.5 21.27,16.39 23,12C21.27,7.61 17,4.5 12,4.5Z',
  }
  const provider = () => (settings && settings.provider) || ''
  const chosen = () => (settings && settings.providers[provider()]) || { model: '', url: '', hasKey: false }
  const ready = () => !!provider() && (chosen().hasKey || (provider() === 'compatible' && chosen().url)) && !!chosen().model

  async function load() {
    try {
      settings = await (await fetch(env.fresh('agent'), { cache: 'no-store' })).json()
    } catch (e) {
      settings = { available: false, provider: '', providers: {} }
    }
    if (!ready()) view = 'settings'
    render()
  }
  async function loadModels() {
    models = []
    try {
      const r = await fetch(env.fresh('agent/models'), { cache: 'no-store' })
      const body = await r.json()
      if (!r.ok) throw new Error(body.error || 'The list of models could not be read')
      models = modelsOf(provider(), body)
      note = models.length ? '' : 'The provider lists no models. Type the name of one.'
    } catch (e) {
      note = e.message
    }
    render()
  }
  async function save(values) {
    note = ''
    try {
      const r = await fetch(env.fresh('agent'), { method: 'PUT', body: JSON.stringify(values) })
      const body = await r.json()
      if (!r.ok) throw new Error(body.error || 'The camera did not save the settings')
      settings = body
    } catch (e) {
      note = e.message
    }
    render()
  }

  // ---- The settings: provider, key, model ----
  function settingsHtml() {
    const p = provider() || 'anthropic'
    const c = (settings.providers[p]) || { model: '', url: '', hasKey: false }
    const model = c.model || DEFAULT_MODEL[p] || ''
    return '<div class="ag-set">'
      + '<h3 class="cap">Provider</h3><div class="ag-tabs">' + Object.keys(LABELS).map((name) => '<button type="button" class="pill small' + (name === p ? ' on' : '') + '" data-provider="' + name + '">' + LABELS[name] + '</button>').join('') + '</div>'
      + (p === 'compatible' ? '<div class="inp"><span class="inp-label">Address</span><input type="text" id="agUrl" spellcheck="false" autocomplete="off" placeholder="https://openrouter.ai/api/v1" value="' + esc(c.url) + '"><p class="inp-help">A server that speaks the OpenAI chat format: OpenRouter, Ollama on a PC in your network (http://&lt;pc&gt;:11434/v1), LM Studio. The address ends before /chat/completions.</p></div>' : '')
      + '<div class="inp"><span class="inp-label">API key</span><input type="password" id="agKey" autocomplete="off" placeholder="' + (c.hasKey ? 'A key is saved. Type a new one to replace it.' : 'Paste the key') + '"><p class="inp-help">' + (p === 'compatible' ? 'Only if the server asks for one.' : 'From ' + KEY_HINT[p] + '.') + ' It is kept on the camera and never shown again. Requests go from the camera to the provider.</p></div>'
      + '<div class="inp"><span class="inp-label">Model</span><input type="text" id="agModel" spellcheck="false" autocomplete="off" placeholder="The name of the model" value="' + esc(model) + '">'
      + (models.length ? '<div class="ag-models">' + models.map((m) => '<button type="button" class="' + (m.id === model ? 'on' : '') + '" data-model="' + esc(m.id) + '">' + esc(m.label) + (m.label !== m.id ? '<span>' + esc(m.id) + '</span>' : '') + '</button>').join('') + '</div>' : '')
      + '<p class="inp-help">' + (models.length ? 'Pick one, or type another name.' : 'Save the key, then the models of the provider are listed here.') + ' The model must be able to call tools.</p></div>'
      + (note ? '<p class="hint warn">' + esc(note) + '</p>' : '')
      + (!settings.available ? '<p class="hint warn">This camera cannot call other hosts, so the agent cannot work here.</p>' : '')
      + '<div class="ag-row"><button type="button" class="pill small primary" id="agSave">Save</button>' + (ready() ? '<button type="button" class="pill small" id="agBack">Back to the chat</button>' : '') + '</div>'
      + '<p class="hint">The agent sends your request, the scripts it reads and the output of test runs to the provider you choose. The provider bills you for it.</p>'
      + '</div>'
  }

  // ---- The chat ----
  function itemHtml(item, i) {
    if (item.kind === 'user') return '<div class="ag-msg user">' + esc(item.text) + '</div>'
    if (item.kind === 'text') return '<div class="ag-msg">' + markdown(item.text, esc) + (item.revert ? '<button type="button" class="ag-revert" data-revert="' + i + '">' + icon(I.undo, 14) + 'Take the changes of this answer back</button>' : '') + '</div>'
    if (item.kind === 'error') return '<div class="ag-msg bad">' + esc(item.text) + (item.retry ? '<button type="button" class="pill small" data-retry="1">Try again</button>' : '') + '</div>'
    if (item.kind === 'ask') return '<div class="ag-ask"><b>Run ' + esc(item.path) + ' on the camera for ' + item.seconds + ' s?</b><p>' + esc(item.reason) + '</p>'
      + (item.answer ? '<p class="ag-done">' + esc(item.answer) + '</p>' : '<div class="ag-row"><button type="button" class="pill small primary" data-answer="yes">Run</button><button type="button" class="pill small" data-answer="always">Always in this chat</button><button type="button" class="pill small" data-answer="no">Skip</button></div>') + '</div>'
    return '<div class="ag-tool' + (item.bad ? ' bad' : '') + '">' + icon(I[item.icon] || I.file, 14) + '<span>' + esc(item.text) + '</span>' + (item.busy ? '<svg class="spin" width="14" height="14" viewBox="0 0 24 24"><path fill="currentColor" d="M12,4V2A10,10 0 0,0 2,12H4A8,8 0 0,1 12,4Z"/></svg>' : '') + '</div>'
  }
  function chatHtml() {
    const empty = !shown.length
    return '<div class="ag-list" id="agList">'
      + (empty ? '<div class="ag-hello"><b>Tell the agent what the script should do.</b><p>It writes the script into the editor, checks it, and asks before it runs anything on the camera.</p><p class="ag-ex">For example: "When object analytics sees one person at the gate, switch output 1 on. With two or more, switch output 2 on as well."</p></div>' : shown.map(itemHtml).join(''))
      + (busy && !waiting ? '<div class="ag-busy"><svg class="spin" width="14" height="14" viewBox="0 0 24 24"><path fill="currentColor" d="M12,4V2A10,10 0 0,0 2,12H4A8,8 0 0,1 12,4Z"/></svg>' + esc(LABELS[provider()] || '') + ' is working…</div>' : '')
      + '</div>'
      + '<form class="ag-form" id="agForm"><textarea id="agText" rows="2" placeholder="' + (empty ? 'What should the script do?' : 'Answer or ask for a change') + '"></textarea>'
      + '<button type="' + (busy ? 'button' : 'submit') + '" class="pill small icon ' + (busy ? 'danger' : 'primary') + '" id="agSend" aria-label="' + (busy ? 'Stop' : 'Send') + '">' + icon(busy ? I.stop : I.send, 18) + '</button></form>'
  }
  function render() {
    if (!settings) { root.innerHTML = '<p class="hint">Loading…</p>'; return }
    const typed = root.querySelector('#agText')
    const kept = typed ? typed.value : ''
    const focused = typed && document.activeElement === typed
    root.innerHTML = '<div class="ag-head"><b>Agent</b><span>' + (ready() ? esc(LABELS[provider()] + ' · ' + chosen().model) : 'not set up') + '</span>'
      + '<button type="button" class="pill small icon" id="agNew" data-tip="New chat"' + (view === 'chat' && shown.length ? '' : ' hidden') + '>' + icon(I.plus, 18) + '</button>'
      + '<button type="button" class="pill small icon' + (view === 'settings' ? ' on' : '') + '" id="agGear" data-tip="Provider, key and model">' + icon(I.gear, 18) + '</button></div>'
      + (view === 'settings' ? settingsHtml() : chatHtml())
    const text = root.querySelector('#agText')
    if (text) { text.value = kept; if (focused) text.focus() }
    const list = root.querySelector('#agList')
    if (list) list.scrollTop = list.scrollHeight
  }
  // The text that is still arriving is put into its bubble without drawing the whole panel again.
  function patchLast() {
    const list = root.querySelector('#agList')
    const item = shown[shown.length - 1]
    const all = list ? list.querySelectorAll('.ag-msg') : []
    const el = all[all.length - 1]
    if (!el || !item || item.kind !== 'text' || list.lastElementChild.previousElementSibling !== el) return render()
    const stick = list.scrollTop + list.clientHeight >= list.scrollHeight - 30
    el.innerHTML = markdown(item.text, esc)
    if (stick) list.scrollTop = list.scrollHeight
  }

  // ---- The tools ----
  const clipText = (text) => (text.length > MAX_OUTPUT ? '(the first part is left out)\n' + text.slice(-MAX_OUTPUT) : text)
  const isOwn = (path) => typeof path === 'string' && path && !path.startsWith('std/') && !path.startsWith('examples/') && !path.includes('..')
  async function remember(path) {
    if (changed.has(path)) return
    const exists = env.files().some((f) => f.path === path)
    changed.set(path, exists ? await env.read(path) : null)
  }
  let pages = { url: '', text: '' } // the page read last, so its next part needs no second request
  const live = new Map() // index of a call that is still arriving -> { path, writer: Promise, latest }
  async function finishWrite(path, text, index) {
    const started = live.get(index)
    live.delete(index)
    const writer = await (started && started.path === path ? started.writer : (await remember(path), env.writer(path)))
    await writer.finish(text)
    const problems = await env.problems(path)
    return 'Saved ' + path + ' (' + text.split('\n').length + ' lines). ' + (problems.length ? 'The editor reports:\n' + problems.join('\n') : 'The editor reports no problems.')
  }
  async function runTool(call, index) {
    const a = call.args
    const say = (iconName, text) => { const item = { kind: 'tool', icon: iconName, text, busy: true }; shown.push(item); render(); return item }
    if (call.bad !== undefined) return { error: true, text: JSON.stringify({ INVALID_JSON: String(call.bad).slice(0, 2000) }) + '\nThe input was not complete JSON. If the file is long, write it in smaller steps.' }
    if (call.name === 'list_files') {
      const item = say('eye', 'Looked at the files')
      item.busy = false
      return { text: env.files().map((f) => f.path + ' (' + f.size + ' bytes)').join('\n') || 'The user has no files yet.' }
    }
    if (call.name === 'read_file') {
      const item = say('eye', 'Read ' + a.path)
      try {
        return { text: clipText(await env.read(String(a.path))) }
      } catch (e) {
        item.bad = true
        return { error: true, text: 'Could not read ' + a.path + ': ' + e.message }
      } finally { item.busy = false }
    }
    if (call.name === 'write_file' || call.name === 'edit_file') {
      if (!isOwn(a.path)) return { error: true, text: 'Only files of the user can be written, not "' + a.path + '".' }
      const item = say('file', (call.name === 'write_file' ? 'Writing ' : 'Changing ') + a.path)
      try {
        let text = a.content
        if (call.name === 'edit_file') {
          const before = await env.read(a.path)
          const count = typeof a.old_text === 'string' && a.old_text ? before.split(a.old_text).length - 1 : 0
          if (count !== 1) { item.bad = true; item.text = 'Could not change ' + a.path; return { error: true, text: count ? 'old_text is in the file ' + count + ' times. Include more of the lines around it.' : 'old_text is not in the file. Read the file and copy the text exactly.' } }
          text = before.replace(a.old_text, () => String(a.new_text ?? ''))
        }
        if (typeof text !== 'string') return { error: true, text: 'Missing the text of the file.' }
        const result = await finishWrite(a.path, text, index)
        item.text = (call.name === 'write_file' ? 'Wrote ' : 'Changed ') + a.path
        return { text: result }
      } catch (e) {
        item.bad = true
        return { error: true, text: 'Could not write ' + a.path + ': ' + e.message }
      } finally { item.busy = false }
    }
    if (call.name === 'run_script') {
      const seconds = Math.max(2, Math.min(60, Math.round(+a.seconds) || 8))
      if (!isOwn(a.path) || !env.files().some((f) => f.path === a.path)) return { error: true, text: 'There is no script "' + a.path + '".' }
      if (!allowRuns) {
        const ask = { kind: 'ask', path: a.path, seconds, reason: String(a.reason || ''), answer: '' }
        shown.push(ask)
        const answer = await new Promise((resolve) => { waiting = { resolve }; render() })
        waiting = null
        ask.answer = answer === 'no' ? 'Skipped' : answer === 'always' ? 'Allowed for this chat' : 'Allowed'
        if (answer === 'always') allowRuns = true
        if (answer === 'no') { render(); return { text: 'The user chose not to run it now. Go on without this run and say what was not tested.' } }
      }
      const item = say('play', 'Running ' + a.path + ' for up to ' + seconds + ' s')
      try {
        const got = await env.run(a.path, seconds)
        item.text = 'Ran ' + a.path
        return { text: (got.stopped ? 'It was still running after ' + seconds + ' s and was stopped.' : 'It ended: ' + (got.note || 'finished') + '.') + '\nOutput:\n' + (clipText(got.lines.join('\n')) || '(nothing was logged)') }
      } catch (e) {
        item.bad = true
        return { error: true, text: 'The run did not start: ' + e.message }
      } finally { item.busy = false }
    }
    if (call.name === 'fetch_url') {
      const url = String(a.url || '')
      const item = say('eye', 'Reading ' + url.replace(/^https?:\/\//, '').slice(0, 60))
      try {
        if (pages.url !== url) {
          const r = await fetch(env.fresh('agent/fetch'), { method: 'POST', body: JSON.stringify({ url }), signal: busy ? busy.signal : undefined })
          const got = await r.json().catch(() => null)
          if (!r.ok || !got) throw new Error((got && got.error) || 'the camera answered ' + r.status)
          if (got.status !== 200) throw new Error('the site answered ' + got.status)
          pages = { url, text: pageText(got.body, got.contentType) }
        }
        const from = Math.max(0, Math.round(+a.offset) || 0)
        const part = pages.text.slice(from, from + MAX_PAGE)
        const next = from + part.length
        item.text = 'Read ' + url.replace(/^https?:\/\//, '').slice(0, 60)
        return { text: (part || '(nothing there)') + (next < pages.text.length ? '\n\n(Characters ' + from + ' to ' + next + ' of ' + pages.text.length + '. Call fetch_url again with offset ' + next + ' for the next part.)' : '') }
      } catch (e) {
        item.bad = true
        return { error: true, text: 'Could not read ' + url + ': ' + e.message }
      } finally { item.busy = false }
    }
    return { error: true, text: 'There is no tool "' + call.name + '".' }
  }

  // ---- One request to the provider ----
  async function ask() {
    const p = provider()
    const body = PROVIDERS[p].body(chosen().model, system, history, (models.find((m) => m.id === chosen().model) || {}).limit)
    const response = await fetch(env.fresh('agent/chat'), { method: 'POST', body: JSON.stringify(body), signal: busy.signal })
    if (!response.ok) throw new Error(((await response.json().catch(() => ({}))).error) || 'The camera answered ' + response.status)
    const stream = events(response)
    const first = await stream.next()
    if (first.done) throw new Error('The provider sent no answer')
    if (first.value.event === 'tunnel-error') {
      const e = json(first.value.data) || {}
      throw new Error(e.status ? providerError(e.status, e.body || '') : 'The camera could not reach the provider: ' + (e.message || 'no connection'))
    }
    async function* rest() {
      for await (const e of stream) {
        if (e.event === 'tunnel-error') throw new Error('The connection to the provider broke: ' + ((json(e.data) || {}).message || 'no connection'))
        if (e.event !== 'tunnel') yield e
      }
    }
    let bubble = null
    return PROVIDERS[p].read(rest(), {
      text(delta) {
        if (!bubble) { bubble = { kind: 'text', text: '' }; shown.push(bubble); bubble.text += delta; render() }
        else { bubble.text += delta; patchLast() }
      },
      // A file is written into the editor while the model is still sending it.
      call(index, name, source) {
        if (name !== 'write_file') return
        const path = partialString(source, 'path')
        const content = partialString(source, 'content')
        if (!path || !path.done || !content || !isOwn(path.text)) return
        let entry = live.get(index)
        if (!entry) {
          entry = { path: path.text, latest: '', writer: remember(path.text).then(() => env.writer(path.text)) }
          entry.writer.catch(() => {})
          live.set(index, entry)
          shown.push({ kind: 'tool', icon: 'file', text: 'Writing ' + path.text, busy: true, live: index })
          bubble = null
          render()
        }
        entry.latest = content.text
        entry.writer.then((writer) => { if (live.get(index) === entry) writer.update(entry.latest) }, () => {})
      },
    })
  }

  // ---- A turn: requests and tool calls until the model has nothing more to do ----
  async function turn() {
    busy = new AbortController()
    const mine = busy
    if (!system) system = instructions(env.context())
    render()
    try {
      for (let step = 0; step < MAX_STEPS; step++) {
        const reply = await ask()
        if (busy !== mine) return
        // The row that showed the file being written is replaced by the row of the finished call.
        shown = shown.filter((item) => item.live === undefined)
        history.push({ role: 'assistant', text: reply.text, calls: reply.calls, native: reply.native })
        if (reply.stop === 'refused') { shown.push({ kind: 'error', text: 'The model declined to answer this request.' }); break }
        if (reply.stop === 'length' && !reply.calls.length) shown.push({ kind: 'error', text: 'The answer was cut off at the length limit of the model.' })
        if (!reply.calls.length) break
        const results = []
        for (let i = 0; i < reply.calls.length; i++) {
          const call = reply.calls[i]
          const result = busy === mine ? await runTool(call, i) : { error: true, text: 'Stopped by the user.' }
          results.push({ id: call.id, name: call.name, text: result.text, error: !!result.error })
        }
        if (busy !== mine) return
        history.push({ role: 'tool', results })
        render()
      }
    } catch (e) {
      if (busy !== mine) return
      // A request that failed is taken out again, so "Try again" sends the same conversation.
      shown = shown.filter((item) => item.live === undefined)
      shown.push({ kind: 'error', text: e.name === 'AbortError' ? 'Stopped.' : e.message, retry: e.name !== 'AbortError' })
    } finally {
      live.clear()
      if (busy === mine) {
        busy = null
        const last = [...shown].reverse().find((item) => item.kind === 'text')
        if (last && changed.size) { last.revert = [...changed]; }
        changed = new Map()
        render()
      }
    }
  }
  function send(text) {
    text = text.trim()
    if (!text || busy) return
    if (sent[sent.length - 1] !== text) sent.push(text)
    recall = -1
    if (!ready()) { view = 'settings'; note = 'Choose a provider, a key and a model first.'; return render() }
    shown = shown.filter((item) => !item.retry)
    history.push({ role: 'user', text })
    shown.push({ kind: 'user', text })
    turn()
  }
  function stop() {
    if (!busy) return
    busy.abort()
    busy = null
    if (waiting) waiting.resolve('no')
    // A turn that was cut after its tool calls must still answer them, or the provider refuses the next request.
    const last = history[history.length - 1]
    if (last && last.role === 'assistant' && last.calls.length) history.push({ role: 'tool', results: last.calls.map((c) => ({ id: c.id, name: c.name, text: 'Stopped by the user.', error: true })) })
    shown = shown.filter((item) => item.live === undefined)
    for (const item of shown) item.busy = false
    shown.push({ kind: 'error', text: 'Stopped.' })
    live.clear()
    changed = new Map()
    render()
  }

  root.addEventListener('submit', (e) => {
    e.preventDefault()
    const text = root.querySelector('#agText')
    const value = text.value
    text.value = ''
    send(value)
  })
  // Arrow up in the empty box brings back what was sent last, again for the one before; arrow down goes forward.
  const sent = []
  let recall = -1
  root.addEventListener('keydown', (e) => {
    if (e.target.id === 'agText' && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && sent.length) {
      const box = e.target
      const up = e.key === 'ArrowUp'
      // Inside a recalled text of several lines the arrows move the caret, until it is in the first or last line.
      const edge = up ? !box.value.slice(0, box.selectionStart).includes('\n') : !box.value.slice(box.selectionEnd).includes('\n')
      if (box.value === '' ? up : recall >= 0 && box.value === sent[recall] && edge) {
        e.preventDefault()
        recall = recall < 0 ? sent.length - 1 : up ? Math.max(0, recall - 1) : recall + 1
        if (recall >= sent.length) recall = -1
        box.value = recall < 0 ? '' : sent[recall]
        box.setSelectionRange(box.value.length, box.value.length)
      }
    }
    if (e.target.id === 'agText' && e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); root.querySelector('#agForm').requestSubmit() }
  })
  root.addEventListener('input', (e) => { if (e.target.id === 'agText') recall = -1 })
  root.addEventListener('click', async (e) => {
    const on = (selector) => e.target.closest(selector)
    if (on('#agSend') && busy) return stop()
    if (on('#agGear')) { view = view === 'settings' ? 'chat' : 'settings'; note = ''; render(); if (view === 'settings' && ready() && !models.length) loadModels(); return }
    if (on('#agBack')) { view = 'chat'; return render() }
    if (on('#agNew')) { if (busy) stop(); history = []; shown = []; system = ''; allowRuns = false; return render() }
    const tab = on('[data-provider]')
    if (tab) { models = []; await save({ provider: tab.dataset.provider }); if (chosen().hasKey || chosen().url) loadModels(); return }
    const model = on('[data-model]')
    if (model) { root.querySelector('#agModel').value = model.dataset.model; for (const b of root.querySelectorAll('[data-model]')) b.classList.toggle('on', b === model); return }
    if (on('#agSave')) {
      const values = { provider: provider() || 'anthropic', model: root.querySelector('#agModel').value.trim() }
      const key = root.querySelector('#agKey').value.trim()
      if (key) values.key = key
      const url = root.querySelector('#agUrl')
      if (url) values.url = url.value.trim()
      await save(values)
      if (note) return
      // A changed provider or model starts from the neutral form of the conversation.
      if (!models.length) await loadModels()
      if (ready() && !note) { view = 'chat'; render() }
      return
    }
    const answer = on('[data-answer]')
    if (answer && waiting) return waiting.resolve(answer.dataset.answer)
    if (on('[data-retry]') && !busy) { shown = shown.filter((item) => !item.retry); return turn() }
    const revert = on('[data-revert]')
    if (revert && !busy) {
      const item = shown[+revert.dataset.revert]
      const list = item.revert
      item.revert = null
      for (const [path, text] of list) await env.restore(path, text)
      shown.push({ kind: 'tool', icon: 'file', text: 'Took back the changes to ' + list.map(([path]) => path).join(', ') })
      history.push({ role: 'user', text: 'I took your last changes back: ' + list.map(([path, text]) => path + (text === null ? ' is deleted again' : ' has its old text again')).join(', ') + '.' })
      history.push({ role: 'assistant', text: 'Understood.', calls: [], native: null })
      render()
    }
  })

  return {
    // The panel was opened.
    show() { if (!settings) load(); else render() },
    // Whether the agent is writing right now (the editor must not save half a file as the user's work).
    get busy() { return !!busy },
  }
}

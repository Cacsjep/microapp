// Monaco, bundled with the app so the editor works on a camera without internet: the editor core,
// the JavaScript language service (completion, hover, checks from bindings.d.ts) and their workers.
// Loaded on demand by main.js; if it fails the page falls back to a plain text field.
import * as monaco from 'monaco-editor/esm/vs/editor/edcore.main'
import 'monaco-editor/esm/vs/language/typescript/monaco.contribution'
import 'monaco-editor/esm/vs/basic-languages/javascript/javascript.contribution'
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker'
import TsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker'

self.MonacoEnvironment = {
  getWorker: (_id, label) => (label === 'javascript' || label === 'typescript' ? new TsWorker() : new EditorWorker()),
}

export { monaco }

// The instructions for an AI assistant that writes services: one Markdown text, built from the sources of the
// repository at build time, so the reference in it is always the one of the code. Served as llms.txt and as SKILL.md.
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(process.cwd(), '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8').replace(/\r\n/g, '\n').trim();

// The public face of a library: the comment at the top of the file and, for every export, its JSDoc and first line.
function library(name: string): string {
	const text = read(`stdlib/${name}`);
	const head = /^(?:\/\/.*\n)+/.exec(text)?.[0] ?? '';
	const parts = [...text.matchAll(/(\/\*\*(?:[^*]|\*(?!\/))*\*\/)\s*\n(export (?:async )?(?:function|const) [^\n]*)/g)].map((m) => `${m[1]}\n${m[2].replace(/\s*\{\s*$/, ';')}`);
	return `${head}\n${parts.join('\n\n')}`;
}

// The rules of a service, shared with the agent of the editor (ui/src/agent.js).
const GUIDE = read('docs/guide.md') + '\n';

export function instructions(): string {
	const wit = readdirSync(join(root, 'wit/deps')).sort().map((pkg) => `### ${pkg}\n\n\`\`\`wit\n${read(`wit/deps/${pkg}/${pkg}.wit`)}\n\`\`\``);
	const libs = readdirSync(join(root, 'stdlib')).filter((f) => f.endsWith('.js')).sort().map((f) => `### std/${f.replace(/\.js$/, '')}\n\n\`\`\`js\n${library(f)}\n\`\`\``);
	const models = ['examples/overlay/weather-widget.js', 'examples/event/daybreak.js', 'examples/std-scene/speed-between-lines.js'].map((path) => `### ${path.split('/').pop()}\n\n\`\`\`js\n${read(path)}\n\`\`\``);
	return [GUIDE, '## Package reference', ...wit, '## Library reference', ...libs, '## Model services', ...models].join('\n\n') + '\n';
}

// The same text as a skill for Claude: a SKILL.md to put into a folder named micro-services.
export function skill(): string {
	return `---
name: micro-services
description: Write a service (a JavaScript file) for the Micro Services app on Axis cameras. Use when asked to write, change or debug a script for Micro Services, an overlay widget for an Axis camera, the inputs of a script (std/inputs), counting or timing objects that cross lines or areas, or anything that names the packages param, vapix, overlay, event, datahub, vdo, kv, storage, files or http of that app.
---

${instructions()}`;
}

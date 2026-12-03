// Copies the files of the service library into public/services/<name>/, where the site serves them as they are:
// the script under its own name and screenshot.jpg. Runs before `npm run dev` and `npm run build`.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const out = join(root, 'website/public/services');
rmSync(out, { recursive: true, force: true });
for (const entry of readdirSync(join(root, 'services'), { withFileTypes: true })) {
	const from = join(root, 'services', entry.name);
	if (!entry.isDirectory() || !existsSync(join(from, 'service.json'))) continue;
	const info = JSON.parse(readFileSync(join(from, 'service.json'), 'utf8'));
	mkdirSync(join(out, entry.name), { recursive: true });
	cpSync(join(from, 'screenshot.jpg'), join(out, entry.name, 'screenshot.jpg'));
	cpSync(join(root, info.script), join(out, entry.name, basename(info.script)));
}

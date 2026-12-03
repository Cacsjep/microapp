// The service library: one folder per service in services/ of the repository, read at build time.
// A folder holds service.json (name, description, script, packages, network) and screenshot.jpg.
// scripts/services.mjs copies the script and the screenshot into public/services/<name>/ before a build.
// `script` is the path of the script from the root of the repository, so a service can be an example of the app too.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

const root = resolve(process.cwd(), '..');
const dir = join(root, 'services');

export type Service = {
	slug: string;
	name: string;
	description: string;
	packages: string[];
	network: string;
	file: string;
};

export function services(): Service[] {
	if (!existsSync(dir)) return [];
	return readdirSync(dir, { withFileTypes: true })
		.filter((entry) => entry.isDirectory() && existsSync(join(dir, entry.name, 'service.json')))
		.map((entry) => {
			const info = JSON.parse(readFileSync(join(dir, entry.name, 'service.json'), 'utf8'));
			return {
				slug: entry.name,
				name: info.name,
				description: info.description,
				packages: info.packages ?? [],
				network: info.network ?? '',
				file: basename(info.script),
			};
		})
		.sort((a, b) => a.name.localeCompare(b.name));
}

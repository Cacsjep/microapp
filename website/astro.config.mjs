// @ts-check
import { defineConfig } from 'astro/config';

// GitHub Pages of the repository: https://cacsjep.github.io/microapp/
export default defineConfig({
	site: 'https://cacsjep.github.io',
	base: '/microapp',
	trailingSlash: 'always',
});

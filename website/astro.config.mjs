// @ts-check
import { defineConfig } from 'astro/config';

// GitHub Pages of the repository: https://cacsjep.github.io/microservices/
export default defineConfig({
	site: 'https://cacsjep.github.io',
	base: '/microservices',
	trailingSlash: 'always',
});

import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';
import { readFileSync } from 'fs';

const pkg = JSON.parse(readFileSync('package.json', 'utf-8'));

export default defineConfig({
	plugins: [sveltekit()],
	define: {
		__APP_VERSION__: JSON.stringify(pkg.version)
	},
	build: {
		// The content security policy only allows fonts from files, not from `data:` URLs
		assetsInlineLimit: (file) => (file.endsWith('.woff2') ? false : undefined)
	},
	server: {
		port: 8788,
		strictPort: false
	}
});

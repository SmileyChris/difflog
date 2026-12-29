import adapter from '@sveltejs/adapter-cloudflare';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';

/** @type {import('@sveltejs/kit').Config} */
const config = {
	preprocess: vitePreprocess(),
	kit: {
		adapter: adapter(),
		prerender: { entries: [] },
		csp: {
			directives: {
				'default-src': ['self'],
				// Cloudflare adds its web analytics script to pages
				'script-src': ['self', 'https://static.cloudflareinsights.com'],
				// Svelte's `style:` directives and transitions need inline styles
				'style-src': ['self', 'unsafe-inline'],
				'img-src': ['self', 'data:'],
				'font-src': ['self'],
				// Keys never leave the browser except to the provider they belong to,
				// so every provider has to be listed here
				'connect-src': [
					'self',
					'https://api.anthropic.com',
					'https://api.openai.com',
					'https://api.deepseek.com',
					'https://generativelanguage.googleapis.com',
					'https://api.perplexity.ai',
					'https://google.serper.dev',
					'https://r.jina.ai',
					'https://cloudflareinsights.com'
				],
				'object-src': ['none'],
				'base-uri': ['self'],
				'form-action': ['self'],
				'frame-ancestors': ['none']
			}
		},
		alias: {
			$lib: 'src/lib',
			$components: 'src/lib/components'
		}
	}
};

export default config;

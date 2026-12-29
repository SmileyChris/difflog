/// <reference types="@sveltejs/kit" />
/// <reference types="@cloudflare/workers-types" />

declare global {
	/** Set by Vite, from package.json */
	const __APP_VERSION__: string;

	namespace App {
		interface Error {
			message: string;
			code?: string;
		}
		interface Locals {}
		interface PageData {}
		interface PageState {}
		interface Platform {
			env: {
				DB: D1Database;
				KV: KVNamespace;
			};
			context: ExecutionContext;
			caches: CacheStorage;
		}
	}
}

export {};

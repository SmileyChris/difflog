/** Runs the real API route handlers against an in-memory D1. Test use only. */
import { createD1 } from './d1';
import * as create from '../routes/api/profile/create/+server';
import * as profile from '../routes/api/profile/[id]/+server';
import * as sync from '../routes/api/profile/[id]/sync/+server';
import * as content from '../routes/api/profile/[id]/content/+server';
import * as status from '../routes/api/profile/[id]/status/+server';
import * as password from '../routes/api/profile/[id]/password/+server';
import * as share from '../routes/api/share/[id]/+server';
import * as reminders from '../routes/api/reminders/+server';
import * as publicDiff from '../routes/api/diff/[id]/public/+server';

const ROUTES: [RegExp, Record<string, any>][] = [
	[/^\/api\/profile\/create$/, create],
	[/^\/api\/profile\/([^/]+)\/sync$/, sync],
	[/^\/api\/profile\/([^/]+)\/content$/, content],
	[/^\/api\/profile\/([^/]+)\/status$/, status],
	[/^\/api\/profile\/([^/]+)\/password$/, password],
	[/^\/api\/profile\/([^/]+)$/, profile],
	[/^\/api\/share\/([^/]+)$/, share],
	[/^\/api\/diff\/([^/]+)\/public$/, publicDiff],
	[/^\/api\/reminders$/, reminders],
];

export interface LoggedRequest { method: string; path: string; search: string; body: any; status: number }

export function createServer() {
	const { db, sqlite } = createD1();
	const log: LoggedRequest[] = [];
	/** Awaited before each request is handled; lets a test act while a request is in flight. */
	const hooks: { before?: (path: string) => void | Promise<void> } = {};

	const fetch = async (input: string, init: RequestInit = {}): Promise<Response> => {
		const url = new URL(input, 'http://app.local');
		const method = init.method ?? 'GET';
		await hooks.before?.(url.pathname);
		for (const [pattern, module] of ROUTES) {
			const match = url.pathname.match(pattern);
			if (!match) continue;
			const response: Response = await module[method]({
				request: new Request(url, init),
				url,
				params: { id: match[1] },
				platform: { env: { DB: db } },
				getClientAddress: () => '127.0.0.1',
			});
			log.push({ method, path: url.pathname, search: url.search, body: init.body ? JSON.parse(String(init.body)) : undefined, status: response.status });
			return response;
		}
		return new Response('Not found', { status: 404 });
	};

	return { fetch: fetch as unknown as typeof globalThis.fetch, db, sqlite, log, hooks };
}

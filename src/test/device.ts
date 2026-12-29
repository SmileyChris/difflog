/**
 * Runs the real client stores as separate devices (or tabs) that talk to a test server.
 * Each device evaluates its own copy of the bundled stores, with its own storage. Test use only.
 */
import { compileModule } from 'svelte/compiler';
import { join } from 'node:path';
import type { createServer } from './server';

let bundle: Promise<string> | undefined;

function buildStores(): Promise<string> {
	return (bundle ??= (async () => {
		const result = await Bun.build({
			entrypoints: [join(import.meta.dir, 'device-entry.ts')],
			target: 'browser',
			format: 'cjs',
			plugins: [{
				name: 'svelte-modules',
				setup(build) {
					build.onResolve({ filter: /^\$app\/environment$/ }, () => ({ path: 'environment', namespace: 'app' }));
					build.onLoad({ filter: /.*/, namespace: 'app' }, () => ({ contents: 'export const browser = true, dev = false;', loader: 'js' }));
					build.onLoad({ filter: /\.svelte\.ts$/ }, async ({ path }) => {
						const js = new Bun.Transpiler({ loader: 'ts' }).transformSync(await Bun.file(path).text());
						return { contents: compileModule(js, { filename: path, generate: 'client' }).js.code, loader: 'js' };
					});
				}
			}]
		});
		if (!result.success) throw new AggregateError(result.logs, 'Could not bundle the stores');
		return result.outputs[0].text();
	})());
}

/** One tab's view of a device's localStorage. Writes send a storage event to the other tabs. */
class TabStorage {
	listeners: ((event: any) => void)[] = [];
	constructor(private data = new Map<string, string>(), private tabs: TabStorage[] = []) {
		tabs.push(this);
	}
	openTab() { return new TabStorage(this.data, this.tabs); }
	getItem(key: string) { return this.data.get(key) ?? null; }
	setItem(key: string, value: string) { this.data.set(key, String(value)); this.notify(key, String(value)); }
	removeItem(key: string) { this.data.delete(key); this.notify(key, null); }
	private notify(key: string, newValue: string | null) {
		for (const tab of this.tabs) {
			if (tab !== this) tab.listeners.forEach((fn) => fn({ key, newValue, storageArea: tab }));
		}
	}
}

export type Device = typeof import('./device-entry') & { localStorage: TabStorage };

/** Open the app on a new device, or in a new tab of an existing one. */
export async function createDevice(server: ReturnType<typeof createServer>, tabOf?: Device): Promise<Device> {
	const code = await buildStores();
	const localStorage = tabOf ? tabOf.localStorage.openTab() : new TabStorage();
	const window = {
		location: { origin: 'http://app.local' },
		addEventListener(type: string, fn: (event: any) => void) {
			if (type === 'storage') localStorage.listeners.push(fn);
		}
	};
	const document = { addEventListener() {}, removeEventListener() {}, visibilityState: 'visible' };

	const module = { exports: {} as any };
	new Function('module', 'exports', 'localStorage', 'sessionStorage', 'window', 'document', 'navigator', 'fetch', code)(
		module, module.exports, localStorage, new TabStorage(), window, document, {}, server.fetch
	);
	return { ...module.exports, localStorage };
}

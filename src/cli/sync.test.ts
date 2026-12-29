import { afterAll, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import * as os from 'node:os';
import { join } from 'node:path';
import { createServer } from '../test/server';
import { createDevice, type Device } from '../test/device';

// Keep well away from the real config and keychain of whoever runs this
const home = mkdtempSync(join(os.tmpdir(), 'difflog-cli-test-'));
const keychain = new Map<string, string>();
mock.module('node:os', () => ({ ...os, homedir: () => home }));
mock.module('cross-keychain', () => ({
	getPassword: async (_: string, name: string) => keychain.get(name) ?? null,
	setPassword: async (_: string, name: string, value: string) => void keychain.set(name, value),
	deletePassword: async (_: string, name: string) => void keychain.delete(name)
}));
const answers: string[] = [];
const ui = await import('./ui');
mock.module('./ui', () => ({ ...ui, prompt: async () => answers.shift() ?? '' }));

const config = await import('./config');
const { sync, syncUpload } = await import('./sync');
const { loginCommand } = await import('./commands/login');
const { profileCommand } = await import('./commands/profile');

const PASSWORD = 'correct horse battery';
const realFetch = globalThis.fetch;
let server: ReturnType<typeof createServer>;
let web: Device;
let id: string;

const diff = (id: string, day = 1) => ({ id, title: id, content: `# ${id}`, generated_at: new Date(Date.UTC(2026, 0, day)).toISOString() });
const webIds = () => web.getHistory().map((d) => d.id).sort();
const cliIds = () => config.getDiffs().map((d) => d.id).sort();

beforeEach(async () => {
	for (const out of [process.stdout, process.stderr]) spyOn(out, 'write').mockImplementation(() => true);
	spyOn(console, 'error').mockImplementation(() => {});
	keychain.clear();
	config.clearAll();
	server = createServer();
	globalThis.fetch = server.fetch;
	web = await createDevice(server);
	id = web.createProfile({ name: 'Test', apiKeys: { anthropic: 'sk-ant' }, languages: [], frameworks: [], tools: [], topics: [], depth: 'standard', customFocus: '' });
	web.addDiff(diff('d1', 1));
	web.addDiff(diff('d2', 2));
	web.toggleStar('d1', 0);
	web.addTldr('d1', 3, { summary: 'short', url: 'https://example.com' });
	await web.shareProfile(PASSWORD);
	await loginCommand(['--profile', id, '--password', PASSWORD]);
});

afterAll(() => {
	globalThis.fetch = realFetch;
	mock.restore();
	rmSync(home, { recursive: true, force: true });
});

test('logging in fetches keys, diffs and stars', () => {
	expect(cliIds()).toEqual(['d1', 'd2']);
	expect(config.getStars()).toHaveLength(1);
	expect(keychain.get('anthropic')).toBe('sk-ant');
	expect(JSON.stringify(config.getProfile())).not.toContain('sk-ant');
});

test('uploads when the web app has synced in between, and leaves TLDRs alone', async () => {
	web.addDiff(diff('web', 3));
	await web.syncContent(PASSWORD);
	config.toggleStar('d2', 5);
	await syncUpload();
	expect(cliIds()).toEqual(['d1', 'd2', 'web']);
	await web.syncContent(PASSWORD);
	expect(web.getStars()).toHaveLength(2);
	expect(web.getTldrsAsArray()).toHaveLength(1);
	expect(web.hasPendingChanges()).toBe(false);
});

test('a star added during an upload is not lost', async () => {
	config.toggleStar('d2', 1);
	server.hooks.before = () => { server.hooks.before = undefined; config.toggleStar('d2', 2); };
	await syncUpload();
	expect(config.getPendingChanges().modifiedStars).toEqual(['d2:2']);
	await syncUpload();
	await web.syncContent(PASSWORD);
	expect(web.getStars()).toHaveLength(3);
});

test('a key removed on the web is removed here', async () => {
	web.updateProfile({ apiKeys: { anthropic: 'sk-ant', serper: 'sk-serper' } });
	await web.syncContent(PASSWORD);
	await sync(config.getSession()!);
	expect(keychain.get('serper')).toBe('sk-serper');
	web.updateProfile({ apiKeys: { anthropic: 'sk-ant' } });
	await web.syncContent(PASSWORD);
	await sync(config.getSession()!);
	expect([...keychain.keys()]).toEqual(['anthropic']);
});

test('changing the password keeps everything on the server', async () => {
	web.shareDiff('d2');
	web.addDiff(diff('unseen', 3));
	await web.syncContent(PASSWORD);
	answers.push(PASSWORD, 'a different password', 'a different password');
	await profileCommand(['password']);

	await web.syncContent('a different password');
	expect(webIds()).toEqual(['d1', 'd2', 'unseen']);
	expect(web.getStars()).toHaveLength(1);
	expect(web.getTldrsAsArray()).toHaveLength(1);
	config.toggleStar('d2', 9);
	await syncUpload();
	await web.syncContent('a different password');
	expect(web.getStars()).toHaveLength(2);
});

test('unsharing and sharing again uploads existing diffs', async () => {
	answers.push('y');
	await profileCommand(['unshare']);
	expect(server.log.filter((r) => r.search.includes('password'))).toEqual([]);
	answers.push(PASSWORD, PASSWORD);
	await profileCommand(['share']);

	const phone = await createDevice(server);
	await phone.importProfile(id, PASSWORD);
	expect(phone.getHistory()).toHaveLength(2);
	expect(phone.getStars()).toHaveLength(1);
});

import { beforeEach, describe, expect, test } from 'bun:test';
import { createServer } from '../../test/server';
import { hashPasswordForTransport } from '$lib/utils/crypto';
import { isAllowedUrl, readCapped } from './http';

const VICTIM = crypto.randomUUID();
const ATTACKER = crypto.randomUUID();
let server: ReturnType<typeof createServer>;
let hashes: Record<string, string>;

const post = (path: string, body: unknown) =>
	server.fetch(`/api/profile/${path}`, { method: 'POST', body: JSON.stringify(body) });

async function createProfile(id: string, name: string) {
	hashes[id] = await hashPasswordForTransport(`pw-${name}`);
	const res = await post('create', { id, name, password_hash: hashes[id], encrypted_api_key: 'k', salt: 's' });
	expect(res.status).toBe(201);
}

const sync = (id: string, body: object) => post(`${id}/sync`, { password_hash: hashes[id], ...body });
const publicDiff = (content: string) => JSON.stringify({ content, generated_at: '2026-01-01T00:00:00Z' });

beforeEach(async () => {
	server = createServer();
	hashes = {};
	await createProfile(VICTIM, 'victim');
	await createProfile(ATTACKER, 'attacker');
});

describe('ownership', () => {
	test("a profile can't replace another profile's diff, stars or TLDRs", async () => {
		await sync(VICTIM, {
			diffs: [{ id: 'd1', encrypted_data: publicDiff('original') }],
			stars: [{ id: 'd1:0', encrypted_data: 'star' }],
			tldrs: [{ id: 'd1:0', encrypted_data: 'tldr' }],
		});
		const res = await sync(ATTACKER, {
			diffs: [{ id: 'd1', encrypted_data: publicDiff('replaced') }],
			stars: [{ id: 'd1:0', encrypted_data: 'x' }],
			tldrs: [{ id: 'd1:0', encrypted_data: 'x' }],
			deleted_diff_ids: ['d1'],
		});
		expect((await res.json() as any).rejected.diffs).toEqual(['d1']);

		const shown = await (await server.fetch('/api/diff/d1/public')).json();
		expect(shown).toMatchObject({ content: 'original', profile_name: 'victim' });
		const mine = await (await post(`${VICTIM}/content`, { password_hash: hashes[VICTIM] })).json() as any;
		expect(mine.stars).toEqual([{ id: 'd1:0', encrypted_data: 'star' }]);
		expect(mine.tldrs).toEqual([{ id: 'd1:0', encrypted_data: 'tldr' }]);
	});

	test('a profile can update its own items', async () => {
		await sync(VICTIM, { diffs: [{ id: 'd1', encrypted_data: publicDiff('v1') }] });
		await sync(VICTIM, { diffs: [{ id: 'd1', encrypted_data: publicDiff('v2') }] });
		expect((await (await server.fetch('/api/diff/d1/public')).json() as any).content).toBe('v2');
	});
});

describe('sync', () => {
	test('refuses changes based on an outdated server state', async () => {
		await sync(VICTIM, { diffs_hash: 'h1' });
		expect((await sync(VICTIM, { base: { diffs_hash: 'old' }, diffs_hash: 'h2' })).status).toBe(409);
		expect((await sync(VICTIM, { base: { diffs_hash: 'h1' }, diffs_hash: 'h2' })).status).toBe(200);
	});

	test('keeps starred diffs past the limit, and drops the oldest others', async () => {
		const diffs = (from: number, count: number) =>
			Array.from({ length: count }, (_, i) => ({ id: `d${from + i}`, encrypted_data: 'x' }));
		await sync(VICTIM, { diffs: diffs(0, 3), stars: [{ id: 'd1:4', encrypted_data: 'x' }] });
		server.sqlite.exec("UPDATE diffs SET created_at = '2020-01-01'");
		await sync(VICTIM, { diffs: diffs(100, 50) });
		const ids = server.sqlite.query('SELECT id FROM diffs').all().map((r: any) => r.id);
		expect(ids).toHaveLength(51);
		expect(ids).toContain('d1');
		expect(ids).not.toContain('d0');
	});

	test('deleting a diff removes its TLDRs only', async () => {
		await sync(VICTIM, { tldrs: ['d1:0', 'd10:0', 'd_:0'].map((id) => ({ id, encrypted_data: 'x' })) });
		await sync(VICTIM, { deleted_diff_ids: ['d1'] });
		expect(server.sqlite.query('SELECT id FROM tldrs ORDER BY id').all()).toEqual([{ id: 'd10:0' }, { id: 'd_:0' }]);
	});

	test('rejects malformed and oversized input', async () => {
		expect((await sync(VICTIM, { diffs: [{ id: 5 }] })).status).toBe(400);
		expect((await sync(VICTIM, { diffs: [{ id: 'd', encrypted_data: 'x'.repeat(1_000_001) }] })).status).toBe(400);
		expect((await post('create', { name: 'x'.repeat(300_000) })).status).toBe(413);
		expect((await post('create', { id: 'nope', name: 'n', password_hash: 'h', encrypted_api_key: 'k', salt: 's' })).status).toBe(400);
	});
});

describe('password lockout', () => {
	test('parallel guesses get five attempts between them', async () => {
		const guesses = Array.from({ length: 40 }, (_, i) =>
			post(`${VICTIM}/content`, { password_hash: `salt:wrong${i}` }));
		const statuses = (await Promise.all(guesses)).map((r) => r.status);
		expect(statuses.filter((s) => s === 401)).toHaveLength(5);
		expect(statuses.filter((s) => s === 429)).toHaveLength(35);
		expect((await post(`${VICTIM}/content`, { password_hash: hashes[VICTIM] })).status).toBe(429);
	});

	test('unlocks after the lockout, and success clears the count', async () => {
		for (let i = 0; i < 5; i++) await post(`${VICTIM}/content`, { password_hash: 'salt:wrong' });
		server.sqlite.exec("UPDATE profiles SET lockout_until = '2020-01-01T00:00:00.000Z', last_failed_at = datetime('now', '-11 minutes')");
		expect((await post(`${VICTIM}/content`, { password_hash: hashes[VICTIM] })).status).toBe(200);
		const retry = await post(`${VICTIM}/content`, { password_hash: 'salt:wrong' });
		expect((await retry.json() as any).attempts_remaining).toBe(4);
	});
});

describe('credentials', () => {
	test('profile accepts the hash in a header, and still in the query for old CLIs', async () => {
		const header = await server.fetch(`/api/profile/${VICTIM}`, { headers: { Authorization: `Bearer ${hashes[VICTIM]}` } });
		expect(header.status).toBe(200);
		const query = await server.fetch(`/api/profile/${VICTIM}?password_hash=${encodeURIComponent(hashes[VICTIM])}`);
		expect(query.status).toBe(200);
		expect((await server.fetch(`/api/profile/${VICTIM}`)).status).toBe(401);
	});

	test('a password change that leaves out a collection is refused', async () => {
		await sync(VICTIM, { stars: [{ id: 'd1:0', encrypted_data: 'star' }] });
		const res = await post(`${VICTIM}/password`, {
			old_password_hash: hashes[VICTIM], new_password_hash: 'a:b', new_encrypted_api_key: 'k', new_salt: 's', diffs: [], stars: [],
		});
		expect(res.status).toBe(400);
		expect(server.sqlite.query('SELECT COUNT(*) AS n FROM stars').get()).toEqual({ n: 1 });
	});
});

describe('article fetching', () => {
	test.each([
		['https://example.com/post', true],
		['http://127.0.0.1/', false],
		['http://0x7f.1/', false],
		['http://[::1]/', false],
		['http://localhost/', false],
		['https://db.internal/', false],
		['https://example.com:8443/', false],
		['https://user:pw@example.com/', false],
		['file:///etc/passwd', false],
	])('%s allowed: %p', (url, allowed) => {
		expect(isAllowedUrl(new URL(url))).toBe(allowed);
	});

	test('reading stops at the byte limit', async () => {
		let pulls = 0;
		const endless = new ReadableStream({ pull(c) { pulls++; c.enqueue(new Uint8Array(100).fill(97)); } });
		const { text, truncated } = await readCapped(endless, 250);
		expect(text).toHaveLength(250);
		expect(truncated).toBe(true);
		expect(pulls).toBeLessThan(10);
	});
});

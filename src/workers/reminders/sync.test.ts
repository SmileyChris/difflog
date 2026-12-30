import { expect, test } from 'bun:test';
import { createServer } from '../../test/server';
import { createDevice } from '../../test/device';

test("a diff synced from one device restarts the reminders on the profile's others, but a star doesn't", async () => {
	const server = createServer();
	const laptop = await createDevice(server);
	const id = laptop.createProfile({ name: 'T', apiKeys: { anthropic: 'k' }, languages: ['Rust'], frameworks: [], tools: [], topics: [], depth: 'quick', customFocus: '' } as any);
	laptop.activeProfileId.value = id;
	const diff = (n: string) => ({ id: n, title: n, content: '- a', generated_at: new Date().toISOString() }) as any;
	laptop.addDiff(diff('d1'));
	await laptop.shareProfile('a long password');

	const old = Date.now() - 5 * 86_400_000;
	server.sqlite.query('INSERT INTO reminders VALUES (?,?,?,?,?,0,?,?,?)').run('https://phone', 'k', 'a', id, old, 'last', 1, old);
	server.sqlite.query('INSERT INTO reminders VALUES (?,?,?,NULL,?,0,?,?,?)').run('https://stranger', 'k', 'a', old, 'last', 1, old);
	const last = (e: string) => server.sqlite.query('SELECT last_diff_at, kind FROM reminders WHERE endpoint = ?').get(e) as any;

	laptop.addStar({ diff_id: 'd1', p_index: 0, added_at: new Date().toISOString() });
	await laptop.syncContent('a long password');
	expect(last('https://phone').last_diff_at).toBe(old);

	laptop.addDiff(diff('d2'));
	await laptop.syncContent('a long password');
	expect(last('https://phone').last_diff_at).toBeGreaterThan(old);
	expect(last('https://phone').kind).toBe('day1');
	expect(last('https://stranger').last_diff_at).toBe(old);
});

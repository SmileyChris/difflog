import { afterEach, beforeEach, expect, setSystemTime, spyOn, test } from 'bun:test';
import { createServer } from '../../test/server';
import { VAPID_PUBLIC_KEY } from '../../lib/utils/reminders';
import { sendDueReminders } from './index';
import { encryptMessage, fromBase64Url, privateJwk, toBase64Url, vapidHeader } from './web-push';

// The example in RFC 8291, section 5
const RFC = {
	auth: 'BTBZMqHH6r4Tts7J_aSIgg',
	p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
	sender: {
		privateKey: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
		publicKey: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8'
	},
	salt: 'DGv6ra1nlYgDCS1FRnbzlw',
	body: 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN'
};
const curve = { name: 'ECDH', namedCurve: 'P-256' };

const HOUR = 3_600_000, DAY = 24 * HOUR;
const START = Date.parse('2026-03-02T14:00:00Z');
const PHONE = 'https://fcm.googleapis.com/fcm/send/phone';

const realFetch = globalThis.fetch;
let pushed: { url: string; headers: Record<string, string> }[] = [];
let answer: () => Response;
let server: ReturnType<typeof createServer>;
let env: { DB: any; VAPID_PRIVATE_KEY: string };

beforeEach(() => {
	setSystemTime(START);
	spyOn(console, 'warn').mockImplementation(() => {});
	pushed = [];
	answer = () => new Response('', { status: 201 });
	server = createServer();
	// Any valid private key will do, as nothing here checks the signature
	env = { DB: server.db, VAPID_PRIVATE_KEY: RFC.sender.privateKey };
	const imported = crypto.subtle.importKey.bind(crypto.subtle);
	spyOn(crypto.subtle, 'importKey').mockImplementation(((format: any, key: any, ...rest: any[]) =>
		(imported as any)(format, format === 'jwk' ? privateJwk(RFC.sender) : key, ...rest)) as any);
	globalThis.fetch = (async (url: string, init: any) => {
		pushed.push({ url, headers: init.headers });
		return answer();
	}) as any;
});
afterEach(() => {
	globalThis.fetch = realFetch;
	(crypto.subtle.importKey as any).mockRestore?.();
	setSystemTime();
});

const signUp = (extra = {}) => server.fetch('/api/reminders', {
	method: 'POST',
	body: JSON.stringify({ endpoint: PHONE, p256dh: RFC.p256dh, auth: RFC.auth, utc_offset: 0, last_diff_at: Date.now(), ...extra })
});
const row = () => server.sqlite.query('SELECT * FROM reminders').get() as any;
/** Run the worker every 15 minutes, as Cloudflare does, and note when it sent something. */
async function runUntil(end: number): Promise<string[]> {
	const sent: string[] = [];
	for (let now = Date.now(); now <= end; now += 15 * 60_000) {
		setSystemTime(now);
		if (!(row()?.due_at <= now)) continue; // Nothing to do; skipping keeps the test fast
		const before = pushed.length;
		await sendDueReminders(env, now);
		if (pushed.length > before) sent.push(new Date(now).toISOString().slice(5, 16));
	}
	return sent;
}

test('messages are encrypted as in the example of RFC 8291', async () => {
	const sender = {
		publicKey: await crypto.subtle.importKey('raw', fromBase64Url(RFC.sender.publicKey), curve, true, []),
		privateKey: await crypto.subtle.importKey('jwk', privateJwk(RFC.sender), curve, true, ['deriveBits'])
	};
	const body = await encryptMessage('When I grow up, I want to be a watermelon', RFC, fromBase64Url(RFC.salt), sender);
	expect(toBase64Url(body)).toBe(RFC.body);
});

test('the signature names the push service and verifies with the public key', async () => {
	const header = await vapidHeader(PHONE, RFC.sender, 'https://x', START);
	const [, head, claims, signature] = header.match(/^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=/)!;
	expect(JSON.parse(new TextDecoder().decode(fromBase64Url(claims)))).toEqual({
		aud: 'https://fcm.googleapis.com', exp: START / 1000 + 12 * 3600, sub: 'https://x'
	});
	const algorithm = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
	const key = await crypto.subtle.importKey('raw', fromBase64Url(RFC.sender.publicKey), algorithm, false, ['verify']);
	expect(await crypto.subtle.verify(algorithm, key, fromBase64Url(signature), new TextEncoder().encode(`${head}.${claims}`))).toBe(true);
});

test('three reminders are sent, then none until the next diff', async () => {
	expect((await signUp()).status).toBe(200);
	expect(await runUntil(START + 20 * DAY)).toEqual(['03-03T14:00', '03-04T14:00', '03-09T10:00']);
	expect(pushed[0].headers).toMatchObject({ 'Content-Encoding': 'aes128gcm', TTL: '21600' });
	expect(pushed[0].headers.Authorization).toContain(`k=${VAPID_PUBLIC_KEY}`);
	await signUp();
	expect(await runUntil(Date.now() + 25 * HOUR)).toEqual(['03-23T14:00']);
});

test('opening the app again neither repeats a reminder nor restarts them', async () => {
	await signUp();
	await runUntil(START + DAY);
	await signUp({ last_diff_at: START });
	expect(await runUntil(START + 2 * DAY)).toEqual(['03-04T14:00']);
});

test('a push service that is down is tried again, but not into the night', async () => {
	await signUp();
	answer = () => new Response('', { status: 503 });
	setSystemTime(START + DAY);
	expect(await runUntil(START + DAY + 12 * HOUR)).toHaveLength(9); // 2 hours
	expect(row().kind).toBe('day2');
	answer = () => new Response('', { status: 201 });
	expect(await runUntil(START + 2 * DAY)).toEqual(['03-04T14:00']);
});

test('an uninstalled app is forgotten, and so is one that is never opened', async () => {
	await signUp();
	answer = () => new Response('', { status: 410 });
	await sendDueReminders(env, START + DAY);
	expect(row()).toBeNull();
	await signUp();
	await sendDueReminders(env, START + 181 * DAY);
	expect(row()).toBeNull();
});

test('turning reminders off removes the device', async () => {
	await signUp();
	await server.fetch('/api/reminders', { method: 'DELETE', body: JSON.stringify({ endpoint: PHONE }) });
	expect(row()).toBeNull();
});

test('only real push services and valid keys are accepted', async () => {
	for (const bad of [
		{ endpoint: 'https://evil.example/x' }, { endpoint: 'http://fcm.googleapis.com/x' }, { endpoint: 'https://fcm.googleapis.com.evil.example/x' },
		{ endpoint: 'https://evilpush.apple.com.x/' }, { endpoint: 'https://user@fcm.googleapis.com/' }, { endpoint: 'nope' }, { endpoint: undefined },
		{ p256dh: 'short' }, { auth: 'short' }, { utc_offset: 'x' }, { utc_offset: 9999 }, { last_diff_at: 'x' }
	]) {
		expect([bad, (await signUp(bad)).status]).toEqual([bad, 400]);
	}
	expect(row()).toBeNull();
	expect((await signUp({ endpoint: 'https://web.push.apple.com/abc', last_diff_at: Date.now() + DAY })).status).toBe(200);
	expect(row().last_diff_at).toBe(START); // a clock that runs ahead
});

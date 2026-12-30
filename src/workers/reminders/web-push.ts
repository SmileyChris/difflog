/** Web Push without dependencies: message encryption (RFC 8291) and signing (RFC 8292). */

export interface PushTarget {
	endpoint: string;
	p256dh: string;
	auth: string;
}

export interface VapidKeys {
	publicKey: string;
	/** The `d` value of the P-256 key */
	privateKey: string;
}

type Bytes = Uint8Array<ArrayBuffer>;

const utf8 = (text: string): Bytes => new TextEncoder().encode(text) as Bytes;

export function fromBase64Url(text: string): Bytes {
	return Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
}

export function toBase64Url(bytes: Uint8Array): string {
	return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function concat(...parts: Uint8Array[]): Bytes {
	const result = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
	let offset = 0;
	for (const part of parts) {
		result.set(part, offset);
		offset += part.length;
	}
	return result;
}

/** A P-256 private key from its raw parts */
export function privateJwk({ publicKey, privateKey }: VapidKeys): JsonWebKey {
	const point = fromBase64Url(publicKey);
	return {
		kty: 'EC', crv: 'P-256', d: privateKey,
		x: toBase64Url(point.slice(1, 33)), y: toBase64Url(point.slice(33, 65))
	};
}

async function hkdf(salt: Bytes, secret: Bytes, info: Bytes, length: number): Promise<Bytes> {
	const key = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
	return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

/** Encrypt a short message so that only the target device can read it. */
export async function encryptMessage(
	message: string,
	target: Pick<PushTarget, 'p256dh' | 'auth'>,
	// Fixed only by the test. Every message needs its own.
	salt: Bytes = crypto.getRandomValues(new Uint8Array(16)),
	sender?: CryptoKeyPair
): Promise<Bytes> {
	const curve = { name: 'ECDH', namedCurve: 'P-256' };
	sender ??= (await crypto.subtle.generateKey(curve, true, ['deriveBits'])) as CryptoKeyPair;
	const senderPublic = new Uint8Array((await crypto.subtle.exportKey('raw', sender.publicKey)) as ArrayBuffer);
	const devicePublic = fromBase64Url(target.p256dh);
	const deviceKey = await crypto.subtle.importKey('raw', devicePublic, curve, false, []);
	const shared = new Uint8Array(await crypto.subtle.deriveBits(
		// Cloudflare's types call this `$public`
		{ name: 'ECDH', public: deviceKey } as unknown as Parameters<SubtleCrypto['deriveBits']>[0],
		sender.privateKey, 256
	));

	const secret = await hkdf(
		fromBase64Url(target.auth), shared, concat(utf8('WebPush: info\0'), devicePublic, senderPublic), 32
	);
	const contentKey = await hkdf(salt, secret, utf8('Content-Encoding: aes128gcm\0'), 16);
	const nonce = await hkdf(salt, secret, utf8('Content-Encoding: nonce\0'), 12);

	const key = await crypto.subtle.importKey('raw', contentKey, 'AES-GCM', false, ['encrypt']);
	const padded = concat(utf8(message), new Uint8Array([2])); // 2 marks the last record
	const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, padded));

	const recordSize = new Uint8Array([0, 0, 16, 0]); // 4096
	return concat(salt, recordSize, new Uint8Array([senderPublic.length]), senderPublic, encrypted);
}

/** Prove to the push service that the message comes from us. */
export async function vapidHeader(endpoint: string, keys: VapidKeys, subject: string, now = Date.now()): Promise<string> {
	const part = (value: unknown) => toBase64Url(utf8(JSON.stringify(value)));
	const unsigned = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({
		aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject
	})}`;
	const algorithm = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' };
	const key = await crypto.subtle.importKey('jwk', privateJwk(keys), algorithm, false, ['sign']);
	const signature = new Uint8Array(await crypto.subtle.sign(algorithm, key, utf8(unsigned)));
	return `vapid t=${unsigned}.${toBase64Url(signature)}, k=${keys.publicKey}`;
}

export async function sendPush(
	target: PushTarget, message: string, keys: VapidKeys, options: { subject: string; ttlSeconds: number }
): Promise<Response> {
	return fetch(target.endpoint, {
		method: 'POST',
		headers: {
			Authorization: await vapidHeader(target.endpoint, keys, options.subject),
			'Content-Encoding': 'aes128gcm',
			'Content-Type': 'application/octet-stream',
			TTL: String(options.ttlSeconds)
		},
		body: await encryptMessage(message, target),
		signal: AbortSignal.timeout(10_000)
	});
}

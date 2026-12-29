/**
 * Request parsing shared by the API routes: size-capped JSON bodies, field
 * checks, and reading the login credential.
 */

export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
	return new Response(JSON.stringify(data), {
		status,
		headers: { 'Content-Type': 'application/json', ...headers }
	});
}

/** A request the client got wrong. Its message is safe to send back. */
export class RequestError extends Error {
	constructor(message: string, readonly status = 400) {
		super(message);
	}
}

/** Turn anything thrown by a handler into a response, without leaking internals. */
export function errorResponse(error: unknown, context: string): Response {
	if (error instanceof RequestError) return json({ error: error.message }, error.status);
	console.error(`${context}:`, error);
	return json({ error: 'Internal server error' }, 500);
}

/** Read at most `maxBytes` of a body, stopping as soon as it goes over. */
export async function readCapped(
	body: ReadableStream<Uint8Array> | null,
	maxBytes: number
): Promise<{ text: string; truncated: boolean }> {
	if (!body) return { text: '', truncated: false };
	const reader = body.getReader();
	const decoder = new TextDecoder();
	let text = '';
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) return { text: text + decoder.decode(), truncated: false };
		const room = maxBytes - size;
		size += value.byteLength;
		text += decoder.decode(value.subarray(0, room), { stream: true });
		if (size > maxBytes) {
			await reader.cancel().catch(() => {});
			return { text, truncated: true };
		}
	}
}

export async function readJson<T>(request: Request, maxBytes: number): Promise<T> {
	const { text, truncated } = await readCapped(request.body as ReadableStream<Uint8Array> | null, maxBytes);
	if (truncated) throw new RequestError('Request too large', 413);
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		throw new RequestError('Invalid JSON');
	}
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new RequestError('Invalid JSON');
	return parsed as T;
}

/**
 * The hashed password, from `Authorization: Bearer <hash>`.
 * CLI versions up to 1.3.0 send it as `?password_hash=`, which ends up in
 * request logs. Drop that fallback once they are no longer in use.
 */
export function getCredential(request: Request, url: URL): string | null {
	const header = request.headers.get('authorization');
	if (header?.startsWith('Bearer ')) return header.slice(7);
	return url.searchParams.get('password_hash');
}

export const LIMITS = {
	/** Whole sync or password-change body */
	SYNC_BODY: 20_000_000,
	PROFILE_BODY: 200_000,
	ITEM: 1_000_000,
	DIFFS: 200,
	STARS: 5000,
	TLDRS: 5000
};

export interface EncryptedItem {
	id: string;
	encrypted_data: string;
}

export function checkString(value: unknown, name: string, max: number, required = false): void {
	if (value === undefined || value === null) {
		if (required) throw new RequestError(`Missing ${name}`);
		return;
	}
	if (typeof value !== 'string' || value.length > max || (required && !value)) {
		throw new RequestError(`Invalid ${name}`);
	}
}

export function checkItems(value: unknown, name: string, max: number): EncryptedItem[] {
	if (value === undefined || value === null) return [];
	if (!Array.isArray(value) || value.length > max) throw new RequestError(`Invalid ${name}`);
	for (const item of value) {
		checkString(item?.id, `${name} id`, 100, true);
		checkString(item?.encrypted_data, `${name} data`, LIMITS.ITEM, true);
	}
	return value;
}

export function checkIds(value: unknown, name: string, max = 10_000): string[] {
	if (value === undefined || value === null) return [];
	if (!Array.isArray(value) || value.length > max) throw new RequestError(`Invalid ${name}`);
	for (const id of value) checkString(id, name, 100, true);
	return value;
}

/** Accepts standard UUIDs, and the undashed ones created by CLI versions up to 1.3.0. */
export function isProfileId(value: unknown): value is string {
	return typeof value === 'string' &&
		/^([0-9a-f]{32}|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i.test(value);
}

export function checkProfileFields(profile: Record<string, unknown>): void {
	checkString(profile.name, 'name', 200);
	checkString(profile.depth, 'depth', 20);
	checkString(profile.custom_focus, 'custom_focus', 10_000);
	for (const field of ['languages', 'frameworks', 'tools', 'topics']) {
		const list = profile[field];
		if (list === undefined || list === null) continue;
		if (!Array.isArray(list) || list.length > 300) throw new RequestError(`Invalid ${field}`);
		for (const entry of list) checkString(entry, field, 200, true);
	}
}

/** Public web pages only: named hosts, over http(s), on the standard ports. */
export function isAllowedUrl(url: URL): boolean {
	if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
	if (url.port || url.username || url.password) return false;
	const host = url.hostname.toLowerCase().replace(/\.$/, '');
	if (host.startsWith('[') || /^[\d.]+$/.test(host)) return false; // IP literals; URL() normalises 0x7f.1 etc.
	return host.includes('.') && !/\.(local|localhost|internal|lan|home|arpa)$/.test(host);
}

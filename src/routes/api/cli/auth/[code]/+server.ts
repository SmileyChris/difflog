import type { RequestHandler } from './$types';
import { errorResponse, json, readJson } from '../../../http';

const CODE_RE = /^[0-9a-f]{12}$/;

/** GET — CLI polls for encrypted session */
export const GET: RequestHandler = async ({ params, platform }) => {
	const KV = platform?.env?.KV;
	if (!KV) return json({ error: 'KV not available' }, 500);

	if (!CODE_RE.test(params.code)) return json({ error: 'Invalid code' }, 400);

	const blob = await KV.get(params.code);
	if (!blob) return json({ pending: true });

	await KV.delete(params.code);
	return json({ session: blob });
};

/** POST — Browser submits encrypted session */
export const POST: RequestHandler = async ({ params, platform, request }) => {
	const KV = platform?.env?.KV;
	if (!KV) return json({ error: 'KV not available' }, 500);

	if (!CODE_RE.test(params.code)) return json({ error: 'Invalid code' }, 400);

	let body: { encrypted_session?: string; expires?: number };
	try {
		body = await readJson(request, 10_000);
	} catch (error) {
		return errorResponse(error, 'CLI auth error');
	}
	if (!body.encrypted_session || typeof body.encrypted_session !== 'string') {
		return json({ error: 'Missing encrypted_session' }, 400);
	}

	// Calculate TTL from expires timestamp (default and max 5 min; KV refuses less than 60s)
	const ttl = body.expires
		? Math.min(300, Math.max(60, Math.ceil((body.expires - Date.now()) / 1000)))
		: 300;

	await KV.put(params.code, body.encrypted_session, { expirationTtl: ttl });
	return json({ ok: true });
};

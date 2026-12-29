/**
 * POST /api/share-code
 * Generate a temporary share code that resolves to a profile ID.
 * Stored in KV with 120s TTL, single-use.
 */

import type { RequestHandler } from './$types';
import { SHARE_CODE_CHARSET, SHARE_CODE_LENGTH } from '$lib/utils/share-code';
import { isProfileId, readJson } from '../http';

const TTL_SECONDS = 120;

function generateCode(): string {
	const bytes = crypto.getRandomValues(new Uint32Array(SHARE_CODE_LENGTH));
	return Array.from(bytes, (b) => SHARE_CODE_CHARSET[b % SHARE_CODE_CHARSET.length]).join('');
}

export const POST: RequestHandler = async ({ request, platform }) => {
	const KV = platform?.env?.KV;
	if (!KV) {
		return new Response(JSON.stringify({ error: 'KV not available' }), {
			status: 500,
			headers: { 'Content-Type': 'application/json' }
		});
	}

	let body: { profile_id?: string };
	try {
		body = await readJson(request, 1000);
	} catch {
		return new Response(JSON.stringify({ error: 'Invalid JSON' }), {
			status: 400,
			headers: { 'Content-Type': 'application/json' }
		});
	}

	if (!isProfileId(body.profile_id)) {
		return new Response(JSON.stringify({ error: 'Invalid profile_id' }), {
			status: 400,
			headers: { 'Content-Type': 'application/json' }
		});
	}

	// Generate code, retry once on collision
	for (let attempt = 0; attempt < 2; attempt++) {
		const code = generateCode();
		const key = `share:${code}`;

		const existing = await KV.get(key);
		if (existing) continue;

		await KV.put(key, body.profile_id, { expirationTtl: TTL_SECONDS });

		return new Response(JSON.stringify({ code }), {
			status: 201,
			headers: { 'Content-Type': 'application/json' }
		});
	}

	return new Response(JSON.stringify({ error: 'Failed to generate unique code, try again' }), {
		status: 503,
		headers: { 'Content-Type': 'application/json' }
	});
};

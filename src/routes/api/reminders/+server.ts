/**
 * POST /api/reminders    Sign a device up, or tell us about its latest diff
 * DELETE /api/reminders  Stop
 *
 * There is no login: the push address is a secret that only the device knows.
 */

import type { RequestHandler } from './$types';
import { nextReminder } from '$lib/utils/reminders';
import { RequestError, checkString, errorResponse, isProfileId, json, readJson } from '../http';

const BODY_LIMIT = 5000;

/** Our server calls these addresses, so only the browser makers' push services will do. */
const PUSH_HOSTS = /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([\w-]+\.)*push\.apple\.com|([\w-]+\.)*notify\.windows\.com)$/;

function checkEndpoint(value: unknown): string {
	checkString(value, 'endpoint', 1000, true);
	let url: URL;
	try {
		url = new URL(value as string);
	} catch {
		throw new RequestError('Invalid endpoint');
	}
	if (url.protocol !== 'https:' || url.port || url.username || url.password || !PUSH_HOSTS.test(url.hostname)) {
		throw new RequestError('Unsupported push service');
	}
	return url.href;
}

function checkTime(value: unknown, now: number): number | null {
	if (value === null || value === undefined) return null;
	if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) throw new RequestError('Invalid last_diff_at');
	return Math.min(value, now);
}

export const POST: RequestHandler = async ({ request, platform }) => {
	const DB = platform?.env?.DB;
	if (!DB) return json({ error: 'Database not available' }, 500);
	try {
		const body = await readJson<Record<string, any>>(request, BODY_LIMIT);
		const now = Date.now();
		const endpoint = checkEndpoint(body.endpoint);
		// An uncompressed P-256 point (65 bytes), and 16 random bytes
		if (!/^B[\w-]{86}$/.test(body.p256dh) || !/^[\w-]{22}$/.test(body.auth)) throw new RequestError('Invalid keys');
		const offset = body.utc_offset;
		if (!Number.isInteger(offset) || Math.abs(offset) > 14 * 60) throw new RequestError('Invalid utc_offset');
		const profileId = isProfileId(body.profile_id) ? body.profile_id : null;
		let lastDiffAt = checkTime(body.last_diff_at, now);

		// Another device may have synced a newer diff that this one hasn't downloaded yet
		if (profileId) {
			const known = await DB.prepare('SELECT last_diff_at FROM reminders WHERE endpoint = ? AND profile_id = ?')
				.bind(endpoint, profileId)
				.first<{ last_diff_at: number | null }>();
			if (known?.last_diff_at) lastDiffAt = Math.max(lastDiffAt ?? 0, known.last_diff_at);
		}

		const next = nextReminder(lastDiffAt, offset, now);
		await DB.prepare(
			`INSERT INTO reminders (endpoint, p256dh, auth, profile_id, last_diff_at, utc_offset, kind, due_at, updated_at)
			VALUES (?1, ?2, ?3, (SELECT id FROM profiles WHERE id = ?4), ?5, ?6, ?7, ?8, ?9)
			ON CONFLICT (endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth,
				profile_id = excluded.profile_id, last_diff_at = excluded.last_diff_at, utc_offset = excluded.utc_offset,
				kind = excluded.kind, due_at = excluded.due_at, updated_at = excluded.updated_at`
		)
			.bind(endpoint, body.p256dh, body.auth, profileId, lastDiffAt, offset, next?.kind ?? null, next?.at ?? null, now)
			.run();
		return json({ success: true });
	} catch (error) {
		return errorResponse(error, 'Reminders error');
	}
};

export const DELETE: RequestHandler = async ({ request, platform }) => {
	const DB = platform?.env?.DB;
	if (!DB) return json({ error: 'Database not available' }, 500);
	try {
		const body = await readJson<{ endpoint?: unknown }>(request, BODY_LIMIT);
		await DB.prepare('DELETE FROM reminders WHERE endpoint = ?').bind(checkEndpoint(body.endpoint)).run();
		return json({ success: true });
	} catch (error) {
		return errorResponse(error, 'Reminders error');
	}
};

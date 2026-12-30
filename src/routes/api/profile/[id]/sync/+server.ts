/**
 * GET/POST /api/profile/[id]/sync
 * Upload encrypted diffs and stars when user wants to share/backup
 * All data is pre-encrypted client-side, hashes computed client-side
 */

import type { RequestHandler } from './$types';
import type { SyncRequest } from '../../../types';
import { STORAGE_LIMITS } from '../../../types';
import { getProfileOrError, verifyAndUpgrade } from '../../../auth';
import { conflictResponse, countNewDiffs, restartReminders, upsertItem } from '../../../content-store';
import {
	LIMITS,
	checkIds,
	checkItems,
	checkProfileFields,
	checkString,
	errorResponse,
	json,
	readJson
} from '../../../http';

/** Cloudflare accepts at most this many cache tags per purge */
const PURGE_BATCH = 30;

export const POST: RequestHandler = async ({ request, params, platform }) => {
	const DB = platform?.env?.DB;
	if (!DB) return json({ error: 'Database not available' }, 500);

	const profileId = params.id;

	try {
		const body = await readJson<SyncRequest>(request, LIMITS.SYNC_BODY);
		if (!body.password_hash) return json({ error: 'Password required' }, 401);

		const diffs = checkItems(body.diffs, 'diffs', LIMITS.DIFFS);
		const stars = checkItems(body.stars, 'stars', LIMITS.STARS);
		const tldrs = checkItems(body.tldrs, 'tldrs', LIMITS.TLDRS);
		const deletedDiffIds = checkIds(body.deleted_diff_ids, 'deleted_diff_ids');
		const deletedStarIds = checkIds(body.deleted_star_ids, 'deleted_star_ids');
		const deletedTldrIds = checkIds(body.deleted_tldr_ids, 'deleted_tldr_ids');
		checkString(body.encrypted_api_key, 'encrypted_api_key', 50_000);
		if (body.profile) checkProfileFields(body.profile);

		const lookup = await getProfileOrError(DB, profileId);
		if (lookup.error) return lookup.error;

		const auth = await verifyAndUpgrade(DB, lookup.profile, profileId, body.password_hash);
		if (auth.error) return auth.error;

		const conflict = conflictResponse(lookup.profile, body.base);
		if (conflict) return conflict;

		if (stars.length + tldrs.length > 0) {
			const counts = await DB.prepare(
				`SELECT (SELECT COUNT(*) FROM stars WHERE profile_id = ?1) AS stars,
					(SELECT COUNT(*) FROM tldrs WHERE profile_id = ?1) AS tldrs`
			)
				.bind(profileId)
				.first<{ stars: number; tldrs: number }>();
			if (counts && (counts.stars > LIMITS.STARS || counts.tldrs > LIMITS.TLDRS)) {
				return json({ error: 'Too many saved items' }, 413);
			}
		}

		const newDiffs = await countNewDiffs(DB, profileId, diffs);
		const upserts = [
			...diffs.map((item) => ({ table: 'diffs' as const, item })),
			...stars.map((item) => ({ table: 'stars' as const, item })),
			...tldrs.map((item) => ({ table: 'tldrs' as const, item }))
		];
		const statements = upserts.map(({ table, item }) => upsertItem(DB, table, profileId, item));

		for (const id of deletedDiffIds) {
			statements.push(
				DB.prepare('DELETE FROM diffs WHERE id = ? AND profile_id = ?').bind(id, profileId),
				// TLDRs belong to a diff and go with it
				DB.prepare(
					"DELETE FROM tldrs WHERE profile_id = ?1 AND substr(id, 1, length(?2) + 1) = ?2 || ':'"
				).bind(profileId, id)
			);
		}
		for (const id of deletedStarIds) {
			statements.push(DB.prepare('DELETE FROM stars WHERE id = ? AND profile_id = ?').bind(id, profileId));
		}
		for (const id of deletedTldrIds) {
			statements.push(DB.prepare('DELETE FROM tldrs WHERE id = ? AND profile_id = ?').bind(id, profileId));
		}

		// Items refused because their id belongs to another profile
		const rejected: { diffs: string[]; stars: string[]; tldrs: string[] } = { diffs: [], stars: [], tldrs: [] };
		if (statements.length > 0) {
			const results = await DB.batch(statements);
			upserts.forEach(({ table, item }, i) => {
				if (results[i].meta.changes === 0) rejected[table].push(item.id);
			});
		}

		// Keep the newest MAX_DIFFS and any with a star on them. Clients apply their own
		// limit; starred diffs don't count here so that this never drops one they kept.
		if (diffs.length > 0) {
			await DB.prepare(
				`
				DELETE FROM diffs
				WHERE profile_id = ?1
					AND id IN (
						SELECT id FROM diffs
						WHERE profile_id = ?1
							AND NOT EXISTS (
								SELECT 1 FROM stars
								WHERE stars.profile_id = ?1
									AND substr(stars.id, 1, length(diffs.id) + 1) = diffs.id || ':'
							)
						ORDER BY created_at DESC, rowid ASC
						LIMIT -1 OFFSET ?2
					)
			`
			)
				.bind(profileId, STORAGE_LIMITS.MAX_DIFFS)
				.run();
		}

		// Use client-provided hashes (client computed over all local content)
		const updateClauses = [
			'failed_attempts = 0',
			'lockout_until = NULL',
			"content_updated_at = datetime('now')",
			"updated_at = datetime('now')"
		];
		const updateValues: any[] = [];

		if (body.diffs_hash) {
			updateClauses.push('diffs_hash = ?');
			updateValues.push(body.diffs_hash);
		}

		if (body.stars_hash) {
			updateClauses.push('stars_hash = ?');
			updateValues.push(body.stars_hash);
		}

		if (body.tldrs_hash) {
			updateClauses.push('tldrs_hash = ?');
			updateValues.push(body.tldrs_hash);
		}

		if (body.encrypted_api_key) {
			updateClauses.push('encrypted_api_key = ?');
			updateValues.push(body.encrypted_api_key);
		}

		if (body.keys_hash) {
			updateClauses.push('keys_hash = ?');
			updateValues.push(body.keys_hash);
		}

		if (body.resolved_sources) {
			updateClauses.push('resolved_sources = ?');
			updateValues.push(JSON.stringify(body.resolved_sources));
		}

		// Update profile metadata if provided
		if (body.profile) {
			if (body.profile.name !== undefined) {
				updateClauses.push('name = ?');
				updateValues.push(body.profile.name);
			}
			if (body.profile.languages !== undefined) {
				updateClauses.push('languages = ?');
				updateValues.push(JSON.stringify(body.profile.languages));
			}
			if (body.profile.frameworks !== undefined) {
				updateClauses.push('frameworks = ?');
				updateValues.push(JSON.stringify(body.profile.frameworks));
			}
			if (body.profile.tools !== undefined) {
				updateClauses.push('tools = ?');
				updateValues.push(JSON.stringify(body.profile.tools));
			}
			if (body.profile.topics !== undefined) {
				updateClauses.push('topics = ?');
				updateValues.push(JSON.stringify(body.profile.topics));
			}
			if (body.profile.depth !== undefined) {
				updateClauses.push('depth = ?');
				updateValues.push(body.profile.depth);
			}
			if (body.profile.custom_focus !== undefined) {
				updateClauses.push('custom_focus = ?');
				updateValues.push(body.profile.custom_focus);
			}
		}

		updateValues.push(profileId);

		await DB.prepare(`UPDATE profiles SET ${updateClauses.join(', ')} WHERE id = ?`)
			.bind(...updateValues)
			.run();

		if (newDiffs > 0) {
			// Not worth failing a sync over
			await restartReminders(DB, profileId).catch((error) => console.error('Restarting reminders failed:', error));
		}

		// Drop cached copies of every diff that changed. That includes ones that were just
		// made private, which can't be told apart here from ones that never were public.
		// Requires the CF_ZONE_ID and CF_API_TOKEN secrets.
		const { CF_ZONE_ID, CF_API_TOKEN } = platform.env as unknown as Record<string, string | undefined>;
		const changedDiffIds = [...diffs.map((d) => d.id), ...deletedDiffIds];
		if (CF_ZONE_ID && CF_API_TOKEN && changedDiffIds.length > 0) {
			const purges = [];
			for (let i = 0; i < changedDiffIds.length; i += PURGE_BATCH) {
				purges.push(
					fetch(`https://api.cloudflare.com/client/v4/zones/${CF_ZONE_ID}/purge_cache`, {
						method: 'POST',
						headers: { Authorization: `Bearer ${CF_API_TOKEN}`, 'Content-Type': 'application/json' },
						body: JSON.stringify({
							tags: changedDiffIds.slice(i, i + PURGE_BATCH).map((id) => `diff-${id}`)
						})
					})
				);
			}
			for (const result of await Promise.allSettled(purges)) {
				if (result.status === 'rejected') console.error('Cache purge failed:', result.reason);
			}
		}

		return json({
			success: true,
			diffs_hash: body.diffs_hash,
			stars_hash: body.stars_hash,
			tldrs_hash: body.tldrs_hash,
			rejected,
			synced: {
				diffs: diffs.length,
				stars: stars.length,
				tldrs: tldrs.length,
				deleted_diffs: deletedDiffIds.length,
				deleted_stars: deletedStarIds.length,
				deleted_tldrs: deletedTldrIds.length
			}
		});
	} catch (error) {
		return errorResponse(error, 'Sync error');
	}
};

// GET to check if sync is needed (compare hashes)
export const GET: RequestHandler = async ({ url, params, platform }) => {
	const DB = platform?.env?.DB;
	if (!DB) {
		return new Response(JSON.stringify({ error: 'Database not available' }), {
			status: 500,
			headers: { 'Content-Type': 'application/json' }
		});
	}

	const profileId = params.id;

	try {
		const clientDiffsHash = url.searchParams.get('diffs_hash');
		const clientStarsHash = url.searchParams.get('stars_hash');
		const clientTldrsHash = url.searchParams.get('tldrs_hash');

		// Public endpoint - just returns whether sync is needed
		const profile = await DB.prepare(
			'SELECT diffs_hash, stars_hash, tldrs_hash, content_updated_at FROM profiles WHERE id = ?'
		)
			.bind(profileId)
			.first<{
				diffs_hash: string | null;
				stars_hash: string | null;
				tldrs_hash: string | null;
				content_updated_at: string | null;
			}>();

		if (!profile) {
			return new Response(JSON.stringify({ error: 'Profile not found' }), {
				status: 404,
				headers: { 'Content-Type': 'application/json' }
			});
		}

		const diffsSyncNeeded = !clientDiffsHash || clientDiffsHash !== profile.diffs_hash;
		const starsSyncNeeded = !clientStarsHash || clientStarsHash !== profile.stars_hash;
		const tldrsSyncNeeded = !clientTldrsHash || clientTldrsHash !== profile.tldrs_hash;

		// Append Z to timestamp so JS parses as UTC
		const serverUpdatedAt = profile.content_updated_at
			? profile.content_updated_at.replace(' ', 'T') + 'Z'
			: null;

		return new Response(
			JSON.stringify({
				needs_sync: diffsSyncNeeded || starsSyncNeeded || tldrsSyncNeeded,
				diffs_sync_needed: diffsSyncNeeded,
				stars_sync_needed: starsSyncNeeded,
				tldrs_sync_needed: tldrsSyncNeeded,
				server_diffs_hash: profile.diffs_hash,
				server_stars_hash: profile.stars_hash,
				server_tldrs_hash: profile.tldrs_hash,
				server_updated_at: serverUpdatedAt
			}),
			{
				headers: { 'Content-Type': 'application/json' }
			}
		);
	} catch (error) {
		return errorResponse(error, 'Sync check error');
	}
};

/**
 * POST /api/profile/[id]/content
 * Download encrypted diffs and stars for a profile
 * Requires password authentication
 */

import type { RequestHandler } from './$types';
import type { ContentRequest, ContentResponse } from '../../../types';
import { getProfileOrError, verifyAndUpgrade } from '../../../auth';
import { LIMITS, errorResponse, readJson } from '../../../http';

export const POST: RequestHandler = async ({ request, params, platform }) => {
	const DB = platform?.env?.DB;
	if (!DB) {
		return new Response(JSON.stringify({ error: 'Database not available' }), {
			status: 500,
			headers: { 'Content-Type': 'application/json' }
		});
	}

	const profileId = params.id;

	try {
		const body = await readJson<ContentRequest>(request, LIMITS.PROFILE_BODY);

		if (!body.password_hash) {
			return new Response(JSON.stringify({ error: 'Password required' }), {
				status: 401,
				headers: { 'Content-Type': 'application/json' }
			});
		}

		const lookup = await getProfileOrError(DB, profileId);
		if (lookup.error) return lookup.error;
		const profile = lookup.profile;

		const auth = await verifyAndUpgrade(DB, profile, profileId, body.password_hash);
		if (auth.error) return auth.error;

		// Check if client already has current content (skip fetching if hashes match)
		const skipDiffs = body.diffs_hash && body.diffs_hash === profile.diffs_hash;
		const skipStars = body.stars_hash && body.stars_hash === profile.stars_hash;
		const skipTldrs = body.tldrs_hash && body.tldrs_hash === profile.tldrs_hash;
		const skipKeys = body.keys_hash && body.keys_hash === profile.keys_hash;

		// Fetch diffs, stars, tldrs only if needed
		let diffs: { id: string; encrypted_data: string }[] = [];
		let stars: { id: string; encrypted_data: string }[] = [];
		let tldrs: { id: string; encrypted_data: string }[] = [];

		if (!skipDiffs) {
			const diffsResult = await DB.prepare(
				'SELECT id, encrypted_data FROM diffs WHERE profile_id = ?'
			)
				.bind(profileId)
				.all<{ id: string; encrypted_data: string }>();
			diffs = diffsResult.results || [];
		}

		if (!skipStars) {
			const starsResult = await DB.prepare(
				'SELECT id, encrypted_data FROM stars WHERE profile_id = ?'
			)
				.bind(profileId)
				.all<{ id: string; encrypted_data: string }>();
			stars = starsResult.results || [];
		}

		if (!skipTldrs) {
			const tldrsResult = await DB.prepare(
				'SELECT id, encrypted_data FROM tldrs WHERE profile_id = ?'
			)
				.bind(profileId)
				.all<{ id: string; encrypted_data: string }>();
			tldrs = tldrsResult.results || [];
		}

		const response: ContentResponse = {
			diffs,
			stars,
			tldrs,
			diffs_skipped: skipDiffs || undefined,
			stars_skipped: skipStars || undefined,
			tldrs_skipped: skipTldrs || undefined,
			encrypted_api_key: skipKeys ? undefined : profile.encrypted_api_key,
			keys_skipped: skipKeys || undefined,
			diffs_hash: profile.diffs_hash,
			stars_hash: profile.stars_hash,
			tldrs_hash: profile.tldrs_hash,
			keys_hash: profile.keys_hash,
			salt: profile.salt,
			// Include profile metadata for sync
			profile: {
				name: profile.name,
				languages: JSON.parse(profile.languages || '[]'),
				frameworks: JSON.parse(profile.frameworks || '[]'),
				tools: JSON.parse(profile.tools || '[]'),
				topics: JSON.parse(profile.topics || '[]'),
				depth: profile.depth,
				custom_focus: profile.custom_focus
			}
		};

		return new Response(JSON.stringify(response), {
			headers: { 'Content-Type': 'application/json' }
		});
	} catch (error) {
		return errorResponse(error, 'Content download error');
	}
};

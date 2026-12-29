/**
 * POST /api/profile/[id]/password
 * Update sync password. The client re-encrypts everything on the server with the
 * new password, and this replaces it all in one transaction.
 */

import type { RequestHandler } from './$types';
import { getProfileOrError, verifyAndUpgrade, hashPasswordWithSalt } from '../../../auth';
import { conflictResponse, upsertItem, type BaseHashes } from '../../../content-store';
import { LIMITS, checkItems, checkString, errorResponse, json, readJson, type EncryptedItem } from '../../../http';

interface PasswordUpdateRequest {
	old_password_hash: string;
	new_password_hash: string;
	new_encrypted_api_key: string;
	new_salt: string;
	base?: BaseHashes;
	diffs: EncryptedItem[];
	stars: EncryptedItem[];
	tldrs: EncryptedItem[];
}

export const POST: RequestHandler = async ({ request, params, platform }) => {
	const DB = platform?.env?.DB;
	if (!DB) return json({ error: 'Database not available' }, 500);

	const profileId = params.id;

	try {
		const body = await readJson<PasswordUpdateRequest>(request, LIMITS.SYNC_BODY);

		if (!body.old_password_hash || !body.new_password_hash) {
			return json({ error: 'Both old and new passwords required' }, 400);
		}
		checkString(body.new_password_hash, 'new_password_hash', 500, true);
		checkString(body.new_encrypted_api_key, 'new_encrypted_api_key', 50_000, true);
		checkString(body.new_salt, 'new_salt', 200, true);

		// Everything not in this request is deleted, so a missing collection must be an
		// error. CLI versions up to 1.3.0 leave out TLDRs and would wipe them.
		if (!body.diffs || !body.stars || !body.tldrs) {
			return json({ error: 'Update difflog to change your password' }, 400);
		}
		const diffs = checkItems(body.diffs, 'diffs', LIMITS.DIFFS * 2);
		const stars = checkItems(body.stars, 'stars', LIMITS.STARS * 2);
		const tldrs = checkItems(body.tldrs, 'tldrs', LIMITS.TLDRS * 2);

		const lookup = await getProfileOrError(DB, profileId);
		if (lookup.error) return lookup.error;

		const auth = await verifyAndUpgrade(DB, lookup.profile, profileId, body.old_password_hash, {
			upgrade: false
		});
		if (auth.error) return auth.error;

		const conflict = conflictResponse(lookup.profile, body.base);
		if (conflict) return conflict;

		const statements: D1PreparedStatement[] = [
			DB.prepare('DELETE FROM diffs WHERE profile_id = ?').bind(profileId),
			DB.prepare('DELETE FROM stars WHERE profile_id = ?').bind(profileId),
			DB.prepare('DELETE FROM tldrs WHERE profile_id = ?').bind(profileId),
			...diffs.map((item) => upsertItem(DB, 'diffs', profileId, item)),
			...stars.map((item) => upsertItem(DB, 'stars', profileId, item)),
			...tldrs.map((item) => upsertItem(DB, 'tldrs', profileId, item))
		];

		// Hash the new password server-side before storing
		const { hash: serverHash, clientSalt } = await hashPasswordWithSalt(body.new_password_hash);

		// Update profile with new password hash, salt, encrypted API key
		statements.push(
			DB.prepare(
				`
				UPDATE profiles
				SET password_hash = ?,
					password_salt = ?,
					salt = ?,
					encrypted_api_key = ?,
					failed_attempts = 0,
					lockout_until = NULL,
					content_updated_at = datetime('now'),
					updated_at = datetime('now')
				WHERE id = ?
			`
			).bind(serverHash, clientSalt, body.new_salt, body.new_encrypted_api_key, profileId)
		);

		// Execute all statements atomically
		await DB.batch(statements);

		return json({ success: true, message: 'Password updated successfully' });
	} catch (error) {
		return errorResponse(error, 'Password update error');
	}
};

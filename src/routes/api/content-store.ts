/**
 * Database statements for a profile's synced content, shared by the sync and
 * password routes.
 */
import type { ProfileRow } from './types';
import { json, type EncryptedItem } from './http';

export type ContentTable = 'diffs' | 'stars' | 'tldrs';

/**
 * Insert or update an item, but never one that belongs to another profile:
 * diff ids are public in share links. A refused write reports 0 changes.
 */
export function upsertItem(db: D1Database, table: ContentTable, profileId: string, item: EncryptedItem): D1PreparedStatement {
	return db
		.prepare(
			`INSERT INTO ${table} (id, profile_id, encrypted_data) VALUES (?, ?, ?)
			ON CONFLICT DO UPDATE SET encrypted_data = excluded.encrypted_data
			WHERE profile_id = excluded.profile_id`
		)
		.bind(item.id, profileId, item.encrypted_data);
}

export interface BaseHashes {
	diffs_hash?: string | null;
	stars_hash?: string | null;
	tldrs_hash?: string | null;
}

/**
 * A client names the server state its changes are based on. If that has moved on,
 * it must download first, or it would overwrite what another device just synced.
 */
export function conflictResponse(profile: ProfileRow, base: BaseHashes | undefined): Response | null {
	if (!base) return null;
	for (const field of ['diffs_hash', 'stars_hash', 'tldrs_hash'] as const) {
		if (field in base && (base[field] ?? null) !== (profile[field] ?? null)) {
			return json({ error: 'Profile changed on another device. Sync and try again.' }, 409);
		}
	}
	return null;
}

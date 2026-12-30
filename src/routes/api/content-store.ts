/**
 * Database statements for a profile's synced content, shared by the sync and
 * password routes.
 */
import type { ProfileRow } from './types';
import { json, type EncryptedItem } from './http';
import { nextReminder } from '$lib/utils/reminders';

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

/** How many of these diffs the profile doesn't have yet */
export async function countNewDiffs(db: D1Database, profileId: string, diffs: EncryptedItem[]): Promise<number> {
	if (diffs.length === 0) return 0;
	const row = await db
		.prepare('SELECT COUNT(*) AS known FROM diffs WHERE profile_id = ? AND id IN (SELECT value FROM json_each(?))')
		.bind(profileId, JSON.stringify(diffs.map((d) => d.id)))
		.first<{ known: number }>();
	return new Set(diffs.map((d) => d.id)).size - (row?.known ?? 0);
}

/**
 * A diff made on one device restarts the reminders on the profile's others.
 * Its real date is encrypted, so count from when it was synced.
 */
export async function restartReminders(db: D1Database, profileId: string, now = Date.now()): Promise<void> {
	const { results } = await db
		.prepare('SELECT endpoint, utc_offset FROM reminders WHERE profile_id = ?')
		.bind(profileId)
		.all<{ endpoint: string; utc_offset: number }>();
	if (results.length === 0) return;
	await db.batch(results.map(({ endpoint, utc_offset }) => {
		const next = nextReminder(now, utc_offset, now);
		return db
			.prepare('UPDATE reminders SET last_diff_at = ?, kind = ?, due_at = ? WHERE endpoint = ?')
			.bind(now, next?.kind ?? null, next?.at ?? null, endpoint);
	}));
}

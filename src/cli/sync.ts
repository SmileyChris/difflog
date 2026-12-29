import {
	getSession, saveSession, getProfile, saveProfile, getDiffs, saveDiffs, getStars, saveStars,
	getPendingChanges, savePendingChanges, getSyncMeta, saveSyncMeta, getApiKeys
} from './config';
import type { Session } from './config';
import { ApiError, BASE, localAwareFetch } from './api';
import {
	buildProfileMetadata, fetchContent, hasPendingChanges, mergeContent, settlePending, uploadContent,
	type Profile as SyncProfile, type SyncSnapshot
} from '../lib/utils/sync';
import { PROVIDER_IDS } from '../lib/utils/providers';
import { deletePassword, setPassword } from 'cross-keychain';
import { SERVICE_NAME } from './ui';

/** Send shared sync requests to the configured server */
export const API = { baseUrl: BASE, fetchFn: localAwareFetch as typeof fetch };

/** Check if the current session has the credentials needed for sync */
export function canSync(): boolean {
	const session = getSession();
	if (!session) return false;
	return !!(session.password && session.passwordSalt && session.salt);
}

/** The stored profile with its keys, credentials and last-seen hashes, as the shared sync code expects it */
export async function getSyncProfile(session: Session): Promise<SyncProfile | null> {
	const profile = getProfile();
	if (!profile) return null;
	const { lastSyncedAt: _, ...hashes } = getSyncMeta();
	return {
		...profile,
		...hashes,
		apiKeys: await getApiKeys(),
		salt: session.salt,
		passwordSalt: session.passwordSalt
	} as SyncProfile;
}

function snapshot(profile: SyncProfile): SyncSnapshot {
	return {
		history: getDiffs(),
		stars: getStars(),
		tldrs: [], // the CLI doesn't keep TLDRs
		profile: JSON.stringify(buildProfileMetadata(profile)),
		keys: JSON.stringify([profile.apiKeys, profile.providerSelections, profile.modelSelections])
	};
}

// One sync at a time: interactive mode starts uploads without waiting for them
let queue: Promise<unknown> = Promise.resolve();
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
	const result = queue.then(fn);
	queue = result.catch(() => {});
	return result;
}

/** Silent upload helper — no-ops if sync isn't available. Changes that don't make it stay pending. */
export async function syncUpload(): Promise<void> {
	const session = getSession();
	if (!session || !canSync()) return;
	try {
		await exclusive(() => upload(session));
	} catch (e) {
		// Another device synced since our last download
		if (e instanceof ApiError && e.status === 409) await sync(session).catch(() => {});
	}
}

/** Upload pending local changes to the server */
async function upload(session: Session): Promise<number> {
	const pending = getPendingChanges();
	const profile = await getSyncProfile(session);
	if (!profile || !hasPendingChanges(pending)) return 0;

	const before = snapshot(profile);
	const result = await uploadContent(
		session.profileId, profile, before.history, before.stars, null, pending, session.password, API
	);

	saveSyncMeta({
		...getSyncMeta(),
		diffsHash: result.diffsHash,
		starsHash: result.starsHash,
		...(result.keysHash && { keysHash: result.keysHash }),
		lastSyncedAt: new Date().toISOString()
	});

	const now = await getSyncProfile(session);
	if (now) savePendingChanges(settlePending(pending, before, getPendingChanges(), snapshot(now), result.rejected));

	return result.uploaded + (pending.profileModified ? 1 : 0) + (pending.keysModified ? 1 : 0);
}

/** Store the server's keys in the OS keychain */
async function applyKeys(keys: Record<string, string | undefined>, removeMissing: boolean): Promise<void> {
	for (const provider of PROVIDER_IDS) {
		const key = keys[provider];
		try {
			if (key) await setPassword(SERVICE_NAME, provider, key);
			else if (removeMissing) await deletePassword(SERVICE_NAME, provider);
		} catch {
			// not in the keychain, or no keychain available
		}
	}
}

/** Download changes from the server and merge with local state */
export async function download(session: Session): Promise<{ downloaded: number; profileUpdated: boolean }> {
	const initial = await getSyncProfile(session);
	if (!initial) return { downloaded: 0, profileUpdated: false };

	const content = await fetchContent(session.profileId, initial, session.password, API);
	const data = { ...content, tldrs: [], tldrs_skipped: true };
	const stored = () => JSON.stringify([getProfile(), getDiffs(), getStars(), getPendingChanges()]);

	for (;;) {
		const before = stored();
		const profile = (await getSyncProfile(session))!;
		const pending = getPendingChanges();
		const result = await mergeContent(
			data, profile, { history: getDiffs(), stars: getStars(), tldrs: [] }, pending, session.password
		);
		if (stored() !== before) continue; // changed while merging, e.g. a star in interactive mode

		const { apiKeys, ...updates } = result.profileUpdates ?? {};
		saveDiffs(result.diffs);
		saveStars(result.stars);
		savePendingChanges(result.remainingPending);
		const current = getProfile()!;
		const updated = { ...current, ...updates } as typeof current;
		const profileUpdated = JSON.stringify(updated) !== JSON.stringify(current);
		if (profileUpdated) saveProfile(updated);

		// A key missing from the server was removed on another device, but only if this
		// one has synced its keys before. Otherwise it may never have been uploaded.
		if (apiKeys) await applyKeys(apiKeys as Record<string, string>, !!getSyncMeta().keysHash);

		if (result.salt !== session.salt) saveSession({ ...session, salt: result.salt });
		saveSyncMeta({
			diffsHash: result.diffsHash,
			starsHash: result.starsHash,
			keysHash: result.keysHash,
			lastSyncedAt: new Date().toISOString()
		});

		return { downloaded: result.downloaded, profileUpdated };
	}
}

/** Full bidirectional sync: download first, then upload. Starts over if another device uploads in between. */
export function sync(session: Session): Promise<{ downloaded: number; uploaded: number; profileUpdated: boolean }> {
	return exclusive(async () => {
		let downloaded = 0;
		let profileUpdated = false;
		for (let attempt = 1; ; attempt++) {
			const result = await download(session);
			downloaded += result.downloaded;
			profileUpdated ||= result.profileUpdated;
			try {
				const uploaded = await upload(getSession() ?? session);
				return { downloaded, uploaded, profileUpdated };
			} catch (e) {
				if (!(e instanceof ApiError && e.status === 409 && attempt < 4)) throw e;
			}
		}
	});
}

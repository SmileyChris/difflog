import { browser } from '$app/environment';
import { persist } from './persist.svelte';
import { activeProfileId, profiles, getProfile, isDemoProfile, updateProfile as updateProfileBase } from './profiles.svelte';
import { histories, initHistoryForProfile, deleteHistoryForProfile } from './history.svelte';
import { bookmarks, initStarsForProfile, deleteStarsForProfile, starId } from './stars.svelte';
import { tldrs, deleteTldrsForProfile, getTldrsAsArray, setTldrsFromArray, tldrKey } from './tldrs.svelte';
import { isGenerating, clearGenerationState, clearStageCache } from './ui.svelte';
import { timeAgo } from '$lib/utils/time.svelte';
import { ApiError, fetchJson } from '$lib/utils/api';
import {
	getSyncPassword,
	setSyncPassword,
	getRememberedPassword,
	setRememberedPassword,
	clearRememberedPassword,
	hasRememberedPassword,
	createEmptyPending,
	upgradePendingChanges,
	trackChange,
	hasPendingChanges as checkPending,
	checkStatus,
	shareProfile as shareProfileApi,
	importProfile as importProfileApi,
	uploadContent,
	fetchContent,
	mergeContent,
	settlePending,
	buildProfileMetadata,
	updatePassword as updatePasswordApi,
	deleteProfileFromServer,
	type PendingChanges,
	type SyncStatus,
	type SyncSnapshot,
	type Profile
} from '$lib/utils/sync';
import { clearKeyCache } from '$lib/utils/crypto';

// Persisted state
const _pendingSync = persist<Record<string, PendingChanges>>('difflog-pending-sync', {});

// One-shot migration: upgrade legacy pending-changes shape (string[] deletions, no tldr fields)
// to the current PendingChanges shape. Idempotent.
if (browser) {
	const raw = _pendingSync.value;
	let changed = false;
	const upgraded: Record<string, PendingChanges> = {};
	for (const [profileId, pending] of Object.entries(raw)) {
		const normalized = upgradePendingChanges(pending as PendingChanges);
		if (normalized !== pending) changed = true;
		upgraded[profileId] = normalized;
	}
	if (changed) _pendingSync.value = upgraded;
}

// Session state
let _syncStatus = $state<SyncStatus | null>(null);
let _syncing = $state(false);
let _syncError = $state<string | null>(null);
let _autoSyncTimeout: ReturnType<typeof setTimeout> | null = null;

// Password state - reactive wrapper around session/localStorage
let _sessionPassword = $state<string | null>(browser ? getSyncPassword() : null);
let _rememberedVersion = $state(0); // Signals changes to localStorage remembered passwords

// State accessors
export const pendingSync = {
	get value() { return _pendingSync.value; },
	set value(val: Record<string, PendingChanges>) { _pendingSync.value = val; }
};

export const syncStatus = {
	get value() { return _syncStatus; },
	set value(val: SyncStatus | null) { _syncStatus = val; }
};

export const syncing = {
	get value() { return _syncing; },
	set value(val: boolean) { _syncing = val; }
};

export const syncError = {
	get value() { return _syncError; },
	set value(val: string | null) { _syncError = val; }
};

// Derived state helpers
export function getSyncState(): 'local' | 'syncing' | 'pending' | 'synced' {
	const profile = getProfile();
	if (!profile?.syncedAt) return 'local';
	if (_syncing) return 'syncing';
	if (!getCachedPassword()) return 'pending';
	return 'synced';
}

export function getLastSyncedAgo(): string {
	const profile = getProfile();
	return profile?.syncedAt ? timeAgo(profile.syncedAt) : '';
}

export function getHasRememberedPassword(): boolean {
	void _rememberedVersion; // Subscribe to remembered password changes
	return activeProfileId.value ? hasRememberedPassword(activeProfileId.value) : false;
}

export function hasRememberedPasswordFor(profileId: string): boolean {
	void _rememberedVersion;
	return hasRememberedPassword(profileId);
}

// Password management
export function getCachedPassword(): string | null {
	if (!browser) return null;

	// Check reactive session state first
	if (_sessionPassword) return _sessionPassword;

	// Fall back to remembered password for active profile (read-only)
	if (activeProfileId.value) {
		void _rememberedVersion; // Subscribe to remembered password changes
		return getRememberedPassword(activeProfileId.value);
	}
	return null;
}

// Restore session password from remembered (call from effects/actions, not derived)
export function restoreSessionPassword(): void {
	if (!browser || _sessionPassword) return;
	if (activeProfileId.value) {
		const remembered = getRememberedPassword(activeProfileId.value);
		if (remembered) {
			_sessionPassword = remembered;
			setSyncPassword(remembered);
		}
	}
}

export function setCachedPassword(val: string | null): void {
	_sessionPassword = val;
	if (!val) clearKeyCache();
	if (browser) {
		setSyncPassword(val);
	}
}

export function rememberPassword(password: string): void {
	if (activeProfileId.value) {
		setRememberedPassword(activeProfileId.value, password);
		_rememberedVersion++;
	}
}

export function forgetPassword(): void {
	setCachedPassword(null);
	if (activeProfileId.value) {
		clearRememberedPassword(activeProfileId.value);
	}
	_rememberedVersion++;
}

// Pending sync management
function pendingFor(profileId: string): PendingChanges {
	return _pendingSync.value[profileId] ?? createEmptyPending();
}

function setPending(profileId: string, pending: PendingChanges): void {
	_pendingSync.value = { ..._pendingSync.value, [profileId]: pending };
}

export function hasPendingChanges(): boolean {
	return activeProfileId.value ? checkPending(pendingFor(activeProfileId.value)) : false;
}

// Change tracking
function scheduleAutoSync(): void {
	if (_autoSyncTimeout) clearTimeout(_autoSyncTimeout);
	_autoSyncTimeout = setTimeout(() => autoSync(), 2000);
}

function trackFlag(flag: 'profileModified' | 'keysModified'): void {
	const profileId = activeProfileId.value;
	if (!profileId || !getProfile()?.syncedAt) return;
	setPending(profileId, { ...pendingFor(profileId), [flag]: true });
	scheduleAutoSync();
}

export function trackProfileModified(): void {
	trackFlag('profileModified');
}

/**
 * Track a change to a diff, star, or TLDR for sync.
 */
function trackItemChange(
	type: 'diff' | 'star' | 'tldr',
	action: 'modified' | 'deleted',
	id: string,
	profileId = activeProfileId.value
): void {
	if (!profileId || !profiles.value[profileId]?.syncedAt) return;
	setPending(profileId, trackChange(pendingFor(profileId), type, action, id));
	scheduleAutoSync();
}

export function trackModifiedDiff(id: string, profileId?: string): void {
	trackItemChange('diff', 'modified', id, profileId);
}

export function trackDeletedDiff(id: string, profileId?: string): void {
	trackItemChange('diff', 'deleted', id, profileId);
}

export function trackModifiedStar(id: string): void {
	trackItemChange('star', 'modified', id);
}

export function trackDeletedStar(id: string, profileId?: string): void {
	trackItemChange('star', 'deleted', id, profileId);
}

export function trackModifiedTldr(id: string): void {
	trackItemChange('tldr', 'modified', id);
}

export function trackDeletedTldr(id: string): void {
	trackItemChange('tldr', 'deleted', id);
}

// Track that API keys or provider selections changed
export function trackKeysModified(): void {
	trackFlag('keysModified');
}

// Update profile with sync tracking
export function updateProfile(updates: Partial<Profile>): void {
	updateProfileBase(updates);

	const syncableFields = ['name', 'languages', 'frameworks', 'tools', 'topics', 'depth', 'customFocus'];
	const hasSyncableChange = syncableFields.some((field) => field in updates);
	if (hasSyncableChange) {
		trackProfileModified();
	}

	const keysFields = ['apiKeys', 'providerSelections', 'modelSelections'];
	const hasKeysChange = keysFields.some((field) => field in updates);
	if (hasKeysChange) {
		trackKeysModified();
	}
}

// Running syncs. Each one belongs to the profile that was active when it started,
// which may not be the active one by the time it finishes.

let _queue: Promise<unknown> = Promise.resolve();
let _running = 0;

/** Run one sync operation at a time, across tabs where the browser supports it. */
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
	const run = async () => {
		_running++;
		_syncing = true;
		_syncError = null;
		try {
			return await fn();
		} finally {
			_syncing = --_running > 0;
		}
	};
	const locks = browser ? navigator.locks : undefined;
	const result = _queue.then(async (): Promise<T> => (locks ? await locks.request('difflog-sync', run) : run()));
	_queue = result.catch(() => {});
	return result;
}

function syncedProfile(profileId: string | null): Profile {
	const profile = profileId ? profiles.value[profileId] : null;
	if (!profile?.syncedAt) throw new Error('Profile not synced to server');
	return profile;
}

function patchProfile(profileId: string, updates: Partial<Profile>): void {
	const current = profiles.value[profileId];
	if (current) profiles.value = { ...profiles.value, [profileId]: { ...current, ...updates } };
}

function snapshot(profileId: string): SyncSnapshot {
	const profile = profiles.value[profileId];
	return {
		history: histories.value[profileId] ?? [],
		stars: bookmarks.value[profileId] ?? [],
		tldrs: getTldrsAsArray(profileId),
		profile: JSON.stringify(buildProfileMetadata(profile)),
		keys: JSON.stringify([profile.apiKeys, profile.providerSelections, profile.modelSelections, profile.migrations])
	};
}

/** The stored values a merge reads. If any was replaced, the merge has to be redone. */
function storedRefs(profileId: string): unknown[] {
	return [
		histories.value[profileId],
		bookmarks.value[profileId],
		tldrs.value[profileId],
		profiles.value[profileId],
		_pendingSync.value[profileId]
	];
}

async function download(profileId: string, password: string): Promise<number> {
	const content = await fetchContent(profileId, syncedProfile(profileId), password);

	for (;;) {
		const refs = storedRefs(profileId);
		const profile = syncedProfile(profileId);
		const result = await mergeContent(content, profile, snapshot(profileId), pendingFor(profileId), password);

		// The user may have starred, deleted or generated something while that ran
		syncedProfile(profileId);
		const now = storedRefs(profileId);
		if (refs.some((ref, i) => ref !== now[i])) continue;

		histories.value = { ...histories.value, [profileId]: result.diffs };
		bookmarks.value = { ...bookmarks.value, [profileId]: result.stars };
		setTldrsFromArray(profileId, result.tldrs);
		patchProfile(profileId, {
			...result.profileUpdates,
			syncedAt: new Date().toISOString(),
			salt: result.salt,
			diffsHash: result.diffsHash,
			starsHash: result.starsHash,
			tldrsHash: result.tldrsHash,
			keysHash: result.keysHash
		});
		setPending(profileId, result.remainingPending);
		return result.downloaded;
	}
}

async function upload(profileId: string, password: string): Promise<number> {
	const profile = syncedProfile(profileId);
	const pending = pendingFor(profileId);
	if (!checkPending(pending)) return 0;

	const before = snapshot(profileId);
	const result = await uploadContent(
		profileId, profile, before.history, before.stars, before.tldrs, pending, password
	);

	if (!profiles.value[profileId]) return result.uploaded; // removed meanwhile
	patchProfile(profileId, {
		syncedAt: new Date().toISOString(),
		diffsHash: result.diffsHash,
		starsHash: result.starsHash,
		tldrsHash: result.tldrsHash,
		...(result.keysHash && { keysHash: result.keysHash })
	});
	setPending(
		profileId,
		settlePending(pending, before, pendingFor(profileId), snapshot(profileId), result.rejected)
	);
	return result.uploaded;
}

// Refresh passwordSalt from server (unauthenticated endpoint)
// Returns true if the salt was updated
async function refreshPasswordSalt(profileId: string): Promise<boolean> {
	try {
		const shareData = await fetchJson<{ password_salt?: string }>(`/api/share/${profileId}`);
		if (shareData.password_salt && shareData.password_salt !== profiles.value[profileId]?.passwordSalt) {
			patchProfile(profileId, { passwordSalt: shareData.password_salt });
			return true;
		}
	} catch {
		// Share endpoint may fail if profile was deleted; ignore
	}
	return false;
}

/** Download, then upload. Starts over if another device uploads in between. */
async function syncProfile(profileId: string, password: string): Promise<{ uploaded: number; downloaded: number }> {
	let downloaded = 0;
	let saltChecked = false;

	for (let attempt = 1; ; attempt++) {
		try {
			downloaded += await download(profileId, password);
			const uploaded = await upload(profileId, password);
			if (activeProfileId.value === profileId) {
				_syncStatus = { exists: true, needsSync: false, content_updated_at: new Date().toISOString() };
			}
			return { uploaded, downloaded };
		} catch (e: unknown) {
			if (!(e instanceof ApiError)) throw e;
			if (e.status === 409 && attempt < 4) continue;
			// The password was changed on another device, so its salt is different now
			if (e.status === 401 && !saltChecked) {
				saltChecked = true;
				if (await refreshPasswordSalt(profileId)) continue;
			}
			throw e;
		}
	}
}

// Sync status checking
export async function checkSyncStatus(): Promise<void> {
	_syncStatus = null;
	const profileId = activeProfileId.value;
	const profile = getProfile();
	if (!profileId || !profile?.syncedAt) return;

	const password = getCachedPassword();
	const status = await checkStatus(profileId, profile);

	if (!status.exists) patchProfile(profileId, { syncedAt: null });
	if (activeProfileId.value !== profileId) return;

	const needsSync = !!status.needsSync || (status.exists && checkPending(pendingFor(profileId)));
	_syncStatus = { ...status, needsSync };

	if (needsSync && password) {
		try {
			await exclusive(() => syncProfile(profileId, password));
		} catch (e: unknown) {
			handleSyncError(e, profileId);
		}
	}
}

// Full sync
export async function syncContent(password: string): Promise<{ uploaded: number; downloaded: number; status: 'synced' | 'uploaded' | 'downloaded' }> {
	const profileId = activeProfileId.value;
	syncedProfile(profileId);

	const { uploaded, downloaded } = await exclusive(() => syncProfile(profileId!, password));
	if (activeProfileId.value === profileId) setCachedPassword(password);

	let status: 'synced' | 'uploaded' | 'downloaded' = 'synced';
	if (uploaded > 0 && downloaded === 0) status = 'uploaded';
	else if (downloaded > 0 && uploaded === 0) status = 'downloaded';

	return { uploaded, downloaded, status };
}

// Auto sync
export async function autoSync(): Promise<void> {
	if (_autoSyncTimeout) {
		clearTimeout(_autoSyncTimeout);
		_autoSyncTimeout = null;
	}

	const profileId = activeProfileId.value;
	const password = getCachedPassword();
	if (!profileId || !password || !getProfile()?.syncedAt) return;

	try {
		await exclusive(() => syncProfile(profileId, password));
	} catch (e: unknown) {
		handleSyncError(e, profileId);
	}
}

// Share profile
export async function shareProfile(password: string): Promise<string> {
	const profileId = activeProfileId.value;
	const profile = getProfile();
	if (!profileId || !profile) throw new Error('No active profile');
	if (isDemoProfile()) throw new Error('Demo profiles cannot be synced. Add a real API key first.');

	await exclusive(async () => {
		const { passwordSalt, salt, keysHash } = await shareProfileApi(profileId, profile, password);

		patchProfile(profileId, {
			salt,
			passwordSalt,
			keysHash,
			diffsHash: undefined,
			starsHash: undefined,
			tldrsHash: undefined,
			syncedAt: new Date().toISOString()
		});
		if (activeProfileId.value === profileId) setCachedPassword(password);

		const { history, stars, tldrs } = snapshot(profileId);
		setPending(profileId, {
			...createEmptyPending(),
			modifiedDiffs: history.map((d) => d.id),
			modifiedStars: stars.map((s) => starId(s)),
			modifiedTldrs: tldrs.map((t) => tldrKey(t.diff_id, t.p_index))
		});

		// The profile is shared either way. Anything not uploaded stays pending.
		try {
			await upload(profileId, password);
		} catch (e) {
			handleSyncError(e, profileId);
		}
	});

	return profileId;
}

// Import profile
export async function importProfile(id: string, password: string): Promise<void> {
	const { profile: importedProfile } = await importProfileApi(id, password);
	const profileId = importedProfile.id;

	flushAutoSync();
	profiles.value = { ...profiles.value, [profileId]: importedProfile };
	initHistoryForProfile(profileId);
	initStarsForProfile(profileId);
	activeProfileId.value = profileId;
	setCachedPassword(password);

	try {
		await exclusive(() => syncProfile(profileId, password));
	} catch (e) {
		// The profile itself is imported. Its content comes with the next sync.
		handleSyncError(e, profileId);
	}
}

// Update password
export async function updatePasswordSync(oldPassword: string, newPassword: string): Promise<void> {
	const profileId = activeProfileId.value;
	syncedProfile(profileId);

	await exclusive(async () => {
		const { passwordSalt, salt, failed } = await updatePasswordApi(
			profileId!, syncedProfile(profileId), oldPassword, newPassword
		);

		patchProfile(profileId!, { salt, passwordSalt });
		if (hasRememberedPassword(profileId!)) setRememberedPassword(profileId!, newPassword);
		_rememberedVersion++;
		if (activeProfileId.value === profileId) setCachedPassword(newPassword);

		// Rows the server had but nobody could read are gone now. Send any copies we have.
		const local = snapshot(profileId!);
		const pending = pendingFor(profileId!);
		const restore = (modified: string[], ids: string[], have: string[]) =>
			[...new Set([...modified, ...ids.filter((id) => have.includes(id))])];
		setPending(profileId!, {
			...pending,
			modifiedDiffs: restore(pending.modifiedDiffs, failed.diffs, local.history.map((d) => d.id)),
			modifiedStars: restore(pending.modifiedStars, failed.stars, local.stars.map((s) => starId(s))),
			modifiedTldrs: restore(pending.modifiedTldrs, failed.tldrs, local.tldrs.map((t) => tldrKey(t.diff_id, t.p_index)))
		});
	});
}

// Error handling helper
function handleSyncError(e: unknown, profileId: string): void {
	console.error('Sync error:', e);
	const unauthorized = e instanceof ApiError && e.status === 401;
	if (unauthorized) {
		clearRememberedPassword(profileId);
		_rememberedVersion++;
	}
	if (activeProfileId.value !== profileId) return;
	if (unauthorized) setCachedPassword(null);
	_syncError = unauthorized ? 'Invalid password' : e instanceof Error ? e.message : 'Sync failed';
}

/** Start a waiting auto sync now, while its profile and password are still the active ones. */
function flushAutoSync(): void {
	if (_autoSyncTimeout) void autoSync();
}

// Switch profile (clears password, then restores from remembered if available)
// Returns false if blocked by an in-progress generation
export function switchProfileWithSync(id: string): boolean {
	if (!profiles.value[id]) return false;
	if (isGenerating()) return false;

	flushAutoSync();
	clearGenerationState();
	clearStageCache();
	_syncError = null;
	setCachedPassword(null);
	activeProfileId.value = id;
	restoreSessionPassword();
	checkSyncStatus();
	return true;
}

// Delete profile with cleanup
export function deleteProfileWithSync(id: string): void {
	const { [id]: _, ...rest } = profiles.value;
	profiles.value = rest;

	deleteHistoryForProfile(id);
	deleteStarsForProfile(id);
	deleteTldrsForProfile(id);
	clearRememberedPassword(id);
	const { [id]: _pending, ...otherPending } = _pendingSync.value;
	_pendingSync.value = otherPending;

	if (activeProfileId.value === id) {
		// The cached password belonged to the deleted profile
		setCachedPassword(null);
		const remaining = Object.keys(profiles.value);
		activeProfileId.value = remaining.length > 0 ? remaining[0] : null;
		restoreSessionPassword();
	}
}

// Remove profile from server (revert to local-only)
export async function removeFromServer(password: string): Promise<void> {
	const profileId = activeProfileId.value;
	syncedProfile(profileId);

	await exclusive(async () => {
		const { passwordSalt } = syncedProfile(profileId);
		if (!passwordSalt) throw new Error('Profile missing password data');
		await deleteProfileFromServer(profileId!, password, passwordSalt);

		// Clear sync state locally (keep profile data, just mark as local-only)
		patchProfile(profileId!, {
			syncedAt: null,
			passwordSalt: undefined,
			salt: undefined,
			diffsHash: undefined,
			starsHash: undefined,
			tldrsHash: undefined,
			keysHash: undefined
		});
		if (activeProfileId.value === profileId) setCachedPassword(null);
		clearRememberedPassword(profileId!);
		_rememberedVersion++;
		setPending(profileId!, createEmptyPending());
	});
}

// Sync if stale (for visibility change)
export function syncIfStale(): void {
	const password = getCachedPassword();
	const profile = getProfile();
	if (!password || !profile?.syncedAt) return;
	const lastSync = new Date(profile.syncedAt).getTime();
	const oneHour = 60 * 60 * 1000;
	if (Date.now() - lastSync > oneHour) {
		autoSync();
	}
}

// Re-export types
export type { PendingChanges, SyncStatus };

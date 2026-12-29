// Composite operations that span multiple domain modules
// These coordinate actions across profiles, history, stars, and sync

import { browser } from '$app/environment';
import type { GenerationDepth } from '$lib/utils/constants';
import { timeAgo } from '$lib/utils/time.svelte';
import { ApiError } from '$lib/utils/api';

import {
	profiles,
	activeProfileId,
	getProfile,
	createProfileBase,
	type Profile
} from './profiles.svelte';

import {
	histories,
	getHistory,
	addDiffBase,
	deleteDiffBase,
	updateDiff,
	initHistoryForProfile,
	type Diff
} from './history.svelte';

import {
	bookmarks,
	getStars,
	isStarred,
	addStarBase,
	removeStarBase,
	removeStarsForDiff,
	initStarsForProfile,
	starId,
	type Star
} from './stars.svelte';

import {
	getTldr,
	setTldrBase,
	removeTldrBase,
	removeTldrsForDiff,
	tldrKey,
	type TldrEntry
} from './tldrs.svelte';

import {
	syncError,
	getCachedPassword,
	setCachedPassword,
	rememberPassword,
	forgetPassword,
	trackModifiedDiff,
	trackDeletedDiff,
	trackModifiedStar,
	trackDeletedStar,
	trackModifiedTldr,
	trackDeletedTldr,
	checkSyncStatus,
	syncContent,
	syncIfStale,
	restoreSessionPassword
} from './sync.svelte';

import {
	syncDropdownPassword,
	syncDropdownRemember,
	setSyncResult
} from './ui.svelte';

// Profile creation with history/stars initialization
export function createProfile(data: {
	name: string;
	apiKeys?: Profile['apiKeys'];
	providerSelections?: Profile['providerSelections'];
	modelSelections?: Profile['modelSelections'];
	languages: string[];
	frameworks: string[];
	tools: string[];
	topics: string[];
	depth: GenerationDepth;
	customFocus: string;
}): string {
	const id = createProfileBase(data);
	initHistoryForProfile(id);
	initStarsForProfile(id);
	return id;
}

// Diff operations with sync tracking
/** Add a diff to a profile, which isn't always the active one: generating takes a while. */
export function addDiff(entry: Diff, profileId = activeProfileId.value): void {
	if (!profileId || !profiles.value[profileId]) return;
	const evicted = addDiffBase(entry, bookmarks.value[profileId] ?? [], profileId);
	trackModifiedDiff(entry.id, profileId);
	for (const diff of evicted) {
		removeTldrsForDiff(diff.id, profileId);
		trackDeletedDiff(diff.id, profileId);
	}
}

export function deleteDiff(id: string, profileId = activeProfileId.value ?? undefined): void {
	const starsToRemove = removeStarsForDiff(id, profileId);
	for (const star of starsToRemove) {
		trackDeletedStar(starId(star), profileId);
	}
	// TLDRs cascade on the server when the diff is deleted (handled by sync endpoint).
	// We still remove them locally to keep UI consistent; no per-TLDR tombstone needed.
	removeTldrsForDiff(id, profileId);
	deleteDiffBase(id, profileId);
	trackDeletedDiff(id, profileId);
}

// Star operations with sync tracking
export function addStar(entry: Star): void {
	addStarBase(entry);
	trackModifiedStar(starId(entry));
}

export function removeStar(diffId: string, pIndex: number): void {
	removeStarBase(diffId, pIndex);
	trackDeletedStar(starId(diffId, pIndex));
}

export function toggleStar(diffId: string, pIndex: number): void {
	if (isStarred(diffId, pIndex)) {
		removeStar(diffId, pIndex);
	} else {
		addStar({ diff_id: diffId, p_index: pIndex, added_at: new Date().toISOString() });
	}
}

// TLDR operations with sync tracking
export function addTldr(diffId: string, pIndex: number, data: { summary: string; url: string }): void {
	const now = new Date().toISOString();
	const existing = getTldr(diffId, pIndex);
	const entry: TldrEntry = {
		summary: data.summary,
		url: data.url,
		created_at: existing?.created_at ?? now,
		updated_at: now
	};
	setTldrBase(diffId, pIndex, entry);
	trackModifiedTldr(tldrKey(diffId, pIndex));
}

export function deleteTldr(diffId: string, pIndex: number): void {
	removeTldrBase(diffId, pIndex);
	trackDeletedTldr(tldrKey(diffId, pIndex));
}

// Public diff sharing
export function shareDiff(diffId: string): boolean {
	const profile = getProfile();
	if (!profile?.syncedAt) return false;
	if (!getHistory().some((d: Diff) => d.id === diffId)) return false;

	updateDiff(diffId, { isPublic: true });
	trackModifiedDiff(diffId);
	return true;
}

export function unshareDiff(diffId: string): boolean {
	if (!getHistory().some((d: Diff) => d.id === diffId)) return false;

	updateDiff(diffId, { isPublic: false });
	trackModifiedDiff(diffId);
	return true;
}

export function isDiffPublic(diffId: string): boolean {
	const history = getHistory();
	const diff = history.find((d: Diff) => d.id === diffId);
	return diff?.isPublic === true;
}

export function getPublicDiffUrl(diffId: string): string {
	if (!browser) return '';
	return `${window.location.origin}/d/${diffId}`;
}

// Sync dropdown action
export async function doSyncFromDropdown(): Promise<void> {
	syncError.value = null;

	const password = getCachedPassword();
	if (password) {
		await performSync(password);
		return;
	}

	if (!syncDropdownPassword.value) return;

	const pwd = syncDropdownPassword.value;
	const shouldRemember = syncDropdownRemember.value;
	await performSync(pwd);

	if (!syncError.value && shouldRemember) {
		rememberPassword(pwd);
	}
}

async function performSync(password: string): Promise<void> {
	try {
		const result = await syncContent(password);
		setSyncResult(result);
	} catch (e: unknown) {
		if (e instanceof ApiError && e.status === 401) {
			if (activeProfileId.value) {
				forgetPassword();
			}
			syncError.value = e.message;
		} else if (e instanceof ApiError && e.status === 429) {
			syncError.value = e.message;
		} else {
			syncError.value = e instanceof Error ? e.message : 'Sync failed';
		}
	}
}

// Migration helpers
function migrateOldData(): void {
	if (!browser) return;
	const oldProfiles = localStorage.getItem('difflog-local-profiles');
	if (oldProfiles) {
		localStorage.removeItem('difflog-local-profiles');
		localStorage.removeItem('difflog-content-hashes');
		sessionStorage.removeItem('difflog-session');
	}
}

/** Type guard to check for legacy star with content field */
function hasLegacyContent(star: Star): star is Star & { content: string } {
	return 'content' in star && star.content !== undefined;
}

/** Type guard to check for legacy diff with html field */
function hasLegacyHtml(diff: Diff): diff is Diff & { html: string } {
	return 'html' in diff && diff.html !== undefined;
}

/** Type guard to check for legacy star with id field */
function hasLegacyId(star: Star): star is Star & { id: string } {
	return 'id' in star && star.id !== undefined;
}

function cleanupOrphanedStars(): void {
	if (!browser) return;
	const stars = getStars();
	const history = getHistory();
	if (!activeProfileId.value || stars.length === 0) return;

	const diffIds = new Set(history.map((d: Diff) => d.id));
	const orphaned = stars.filter((s: Star) => !diffIds.has(s.diff_id));
	if (orphaned.length > 0) {
		for (const star of orphaned) {
			trackDeletedStar(starId(star));
		}
		bookmarks.value = {
			...bookmarks.value,
			[activeProfileId.value]: stars.filter((s: Star) => diffIds.has(s.diff_id))
		};
		console.log(`[Cleanup] Removed ${orphaned.length} orphaned star(s)`);
	}
}

function migrateToReferenceStars(): void {
	if (!browser) return;
	const stars = getStars();
	const history = getHistory();

	if (activeProfileId.value && stars.length > 0) {
		const hasLegacyStars = stars.some(hasLegacyContent);
		if (hasLegacyStars) {
			bookmarks.value = { ...bookmarks.value, [activeProfileId.value]: [] };
			console.log('[Migration] Cleared legacy content-based stars');
		}
	}

	if (activeProfileId.value && history.length > 0) {
		const hasStoredHtml = history.some(hasLegacyHtml);
		if (hasStoredHtml) {
			histories.value = {
				...histories.value,
				[activeProfileId.value]: history.map((d: Diff) => {
					if (hasLegacyHtml(d)) {
						const { html, ...rest } = d;
						return rest;
					}
					return d;
				})
			};
			console.log('[Migration] Removed stored HTML from diffs');
		}
	}

	if (activeProfileId.value && stars.length > 0) {
		const hasIdField = stars.some(hasLegacyId);
		if (hasIdField) {
			const seen = new Set<string>();
			const filtered = stars
				.filter((s: Star) => {
					const key = starId(s);
					if (seen.has(key)) return false;
					seen.add(key);
					return true;
				})
				.map((s: Star) => {
					if (hasLegacyId(s)) {
						const { id, ...rest } = s;
						return rest as Star;
					}
					return s;
				});
			bookmarks.value = { ...bookmarks.value, [activeProfileId.value]: filtered };
			console.log('[Migration] Removed id field from stars');
		}
	}
}

// Initialize app (runs once per session)
let initialized = false;
export function initApp(): void {
	if (!browser || initialized) return;
	initialized = true;

	migrateOldData();
	migrateToReferenceStars();
	cleanupOrphanedStars();
	restoreSessionPassword();
	checkSyncStatus();

	document.addEventListener('visibilitychange', () => {
		if (document.visibilityState === 'visible') {
			syncIfStale();
		}
	});
}

// Re-export timeAgo for convenience
export { timeAgo as formatTimeAgo };

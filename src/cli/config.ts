import { mkdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { getPassword } from 'cross-keychain';
import { PROVIDER_IDS } from '../lib/utils/providers';
import { SERVICE_NAME, plain } from './ui';
import type { Diff, Star, ProfileCore, PendingChanges as SharedPendingChanges, ResolvedMapping } from '../lib/types/sync';

export type { Diff, Star } from '../lib/types/sync';

const CONFIG_DIR = join(homedir(), '.config', 'difflog');

function ensureDir(): void {
	mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
}

function readJson<T>(filename: string): T | null {
	try {
		return JSON.parse(readFileSync(join(CONFIG_DIR, filename), 'utf-8'));
	} catch {
		return null;
	}
}

function writeJson(filename: string, data: unknown): void {
	ensureDir();
	writeFileSync(join(CONFIG_DIR, filename), JSON.stringify(data, null, 2), { mode: 0o600 });
}

function removeFile(filename: string): void {
	try {
		unlinkSync(join(CONFIG_DIR, filename));
	} catch {
		// ignore if not exists
	}
}

// API keys

export async function getConfiguredKeys(): Promise<Set<string>> {
	const configured = new Set<string>();
	for (const provider of PROVIDER_IDS) {
		try {
			const key = await getPassword(SERVICE_NAME, provider);
			if (key) configured.add(provider);
		} catch {
			// Not configured
		}
	}
	return configured;
}

export async function getApiKeys(): Promise<Record<string, string>> {
	const keys: Record<string, string> = {};
	for (const provider of PROVIDER_IDS) {
		try {
			const key = await getPassword(SERVICE_NAME, provider);
			if (key) { keys[provider] = key; continue; }
		} catch { /* skip */ }
		const envVar = `${provider.toUpperCase()}_API_KEY`;
		if (process.env[envVar]) keys[provider] = process.env[envVar]!;
	}
	return keys;
}

// Session

export interface Session {
	profileId: string;
	password: string;
	passwordSalt: string;
	salt: string;
}

export function getSession(): Session | null {
	return readJson<Session>('session.json');
}

export function saveSession(session: Session): void {
	writeJson('session.json', session);
}

export function clearSession(): void {
	removeFile('session.json');
	removeFile('profile.json');
	removeFile('diffs.json');
	removeFile('pending.json');
	removeFile('sync-meta.json');
}

export function clearAll(): void {
	removeFile('session.json');
	removeFile('profile.json');
	removeFile('diffs.json');
	removeFile('read-state.json');
	removeFile('stars.json');
	removeFile('pending.json');
	removeFile('sync-meta.json');
}

// Profile

export interface Profile extends ProfileCore {
	languages: string[];
	frameworks: string[];
	tools: string[];
	topics: string[];
	resolvedMappings?: Record<string, ResolvedMapping>;
}

/**
 * Seed empty `modelSelections` (= current provider defaults) for profiles
 * that predate the per-step model picker, then record the seed flag. The
 * flag tells the next sync peer (web/CLI) to treat our values as already-
 * migrated rather than re-running its own seed and clobbering ours.
 * Mirrors the web migration in src/lib/stores/profiles.svelte.ts.
 */
function seedLegacyModelSelections(profile: Profile): boolean {
	if (profile.migrations?.modelSelectionsSeeded) return false;
	if (!profile.modelSelections) {
		profile.modelSelections = { search: null, curation: null, synthesis: null };
	}
	profile.migrations = { ...profile.migrations, modelSelectionsSeeded: true };
	return true;
}

export function getProfile(): Profile | null {
	const profile = readJson<Profile>('profile.json');
	if (profile && seedLegacyModelSelections(profile)) {
		writeJson('profile.json', profile);
	}
	return profile;
}

export function saveProfile(profile: Profile): void {
	// Names and topics can come from another device, and get printed all over the place
	writeJson('profile.json', JSON.parse(
		JSON.stringify(profile, (_key, value) => (typeof value === 'string' ? plain(value) : value))
	));
}

export function clearProviderSelections(provider: string): void {
	const profile = getProfile();
	if (!profile?.providerSelections) return;
	const sel = profile.providerSelections;
	let changed = false;
	if (sel.search === provider) { sel.search = null; changed = true; }
	if (sel.curation === provider) { sel.curation = null; changed = true; }
	if (sel.synthesis === provider) { sel.synthesis = null; changed = true; }
	if (changed) saveProfile(profile);
}

// Diffs

export function getDiffs(): Diff[] {
	return readJson<Diff[]>('diffs.json') || [];
}

export function saveDiffs(diffs: Diff[]): void {
	writeJson('diffs.json', diffs);
}

// Read state

export interface ReadState {
	// Map of diffId to set of read topic indices
	[diffId: string]: number[];
}

export function getReadState(): ReadState {
	return readJson<ReadState>('read-state.json') || {};
}

export function saveReadState(state: ReadState): void {
	writeJson('read-state.json', state);
}

export function isTopicRead(diffId: string, topicIndex: number): boolean {
	const state = getReadState();
	return state[diffId]?.includes(topicIndex) ?? false;
}

export function markTopicRead(diffId: string, topicIndex: number): void {
	const state = getReadState();
	if (!state[diffId]) {
		state[diffId] = [];
	}
	if (!state[diffId].includes(topicIndex)) {
		state[diffId].push(topicIndex);
		saveReadState(state);
	}
}

export function toggleTopicRead(diffId: string, topicIndex: number): boolean {
	const state = getReadState();
	if (!state[diffId]) {
		state[diffId] = [];
	}
	const index = state[diffId].indexOf(topicIndex);
	if (index >= 0) {
		state[diffId].splice(index, 1);
		saveReadState(state);
		return false; // now unread
	} else {
		state[diffId].push(topicIndex);
		saveReadState(state);
		return true; // now read
	}
}

// Stars (bookmarks)

export function getStars(): Star[] {
	return readJson<Star[]>('stars.json') || [];
}

export function saveStars(stars: Star[]): void {
	writeJson('stars.json', stars);
}

export function isStarred(diffId: string, pIndex: number): boolean {
	return getStars().some(s => s.diff_id === diffId && s.p_index === pIndex);
}

export function toggleStar(diffId: string, pIndex: number): boolean {
	const stars = getStars();
	const idx = stars.findIndex(s => s.diff_id === diffId && s.p_index === pIndex);
	if (idx >= 0) {
		stars.splice(idx, 1);
		saveStars(stars);
		trackStarDeleted(`${diffId}:${pIndex}`);
		return false; // unstarred
	} else {
		stars.unshift({ diff_id: diffId, p_index: pIndex, added_at: new Date().toISOString() });
		saveStars(stars);
		trackStarModified(`${diffId}:${pIndex}`);
		return true; // starred
	}
}

// Pending changes (sync tracking)

export type PendingChanges = SharedPendingChanges;

function emptyPending(): PendingChanges {
	return {
		modifiedDiffs: [],
		modifiedStars: [],
		modifiedTldrs: [],
		deletedDiffs: [],
		deletedStars: [],
		deletedTldrs: [],
		profileModified: false,
		keysModified: false
	};
}

export function getPendingChanges(): PendingChanges {
	const raw = readJson<Partial<PendingChanges> & { deletedDiffs?: unknown; deletedStars?: unknown }>('pending.json');
	if (!raw) return emptyPending();
	const now = new Date().toISOString();
	const normalize = (list: unknown) => {
		if (!Array.isArray(list)) return [];
		return list.map((item) => {
			if (typeof item === 'string') return { id: item, deletedAt: now };
			if (item && typeof item === 'object' && 'id' in item && 'deletedAt' in item) {
				return item as { id: string; deletedAt: string };
			}
			return null;
		}).filter((x): x is { id: string; deletedAt: string } => x !== null);
	};
	return {
		modifiedDiffs: raw.modifiedDiffs || [],
		modifiedStars: raw.modifiedStars || [],
		modifiedTldrs: raw.modifiedTldrs || [],
		deletedDiffs: normalize(raw.deletedDiffs),
		deletedStars: normalize(raw.deletedStars),
		deletedTldrs: normalize(raw.deletedTldrs),
		profileModified: raw.profileModified || false,
		keysModified: raw.keysModified || false
	};
}

export function savePendingChanges(pending: PendingChanges): void {
	writeJson('pending.json', pending);
}

export function clearPendingChanges(): void {
	removeFile('pending.json');
}

export function trackDiffModified(diffId: string): void {
	const pending = getPendingChanges();
	pending.deletedDiffs = pending.deletedDiffs.filter(d => d.id !== diffId);
	if (!pending.modifiedDiffs.includes(diffId)) {
		pending.modifiedDiffs.push(diffId);
	}
	savePendingChanges(pending);
}

export function trackStarModified(starId: string): void {
	const pending = getPendingChanges();
	pending.deletedStars = pending.deletedStars.filter(d => d.id !== starId);
	if (!pending.modifiedStars.includes(starId)) {
		pending.modifiedStars.push(starId);
	}
	savePendingChanges(pending);
}

export function trackStarDeleted(starId: string): void {
	const pending = getPendingChanges();
	pending.modifiedStars = pending.modifiedStars.filter(id => id !== starId);
	if (!pending.deletedStars.some(d => d.id === starId)) {
		pending.deletedStars.push({ id: starId, deletedAt: new Date().toISOString() });
	}
	savePendingChanges(pending);
}

export function trackDiffDeleted(diffId: string): void {
	const pending = getPendingChanges();
	pending.modifiedDiffs = pending.modifiedDiffs.filter(id => id !== diffId);
	if (!pending.deletedDiffs.some(d => d.id === diffId)) {
		pending.deletedDiffs.push({ id: diffId, deletedAt: new Date().toISOString() });
	}
	savePendingChanges(pending);
}

/** Mark a diff that was dropped from the history as deleted, along with its stars. */
export function forgetDiff(diffId: string): void {
	const [gone, kept] = [true, false].map(match => getStars().filter(s => (s.diff_id === diffId) === match));
	if (gone.length > 0) saveStars(kept);
	for (const star of gone) trackStarDeleted(`${star.diff_id}:${star.p_index}`);
	trackDiffDeleted(diffId);
}

export function trackProfileModified(): void {
	const pending = getPendingChanges();
	pending.profileModified = true;
	savePendingChanges(pending);
}

export function trackKeysModified(): void {
	const pending = getPendingChanges();
	pending.keysModified = true;
	savePendingChanges(pending);
}

// Sync metadata

export interface SyncMeta {
	diffsHash?: string;
	starsHash?: string;
	keysHash?: string;
	lastSyncedAt?: string;
}

export function getSyncMeta(): SyncMeta {
	return readJson<SyncMeta>('sync-meta.json') || {};
}

export function saveSyncMeta(meta: SyncMeta): void {
	writeJson('sync-meta.json', meta);
}

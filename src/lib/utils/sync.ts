import {
  encryptApiKeys,
  hashPasswordForTransport,
  encryptData,
  computeContentHash,
  uint8ToBase64
} from './crypto';
import { type GenerationDepth } from './constants';
import { ApiError, fetchJson, postJson, type FetchFn } from './api';
import { STORAGE_KEYS } from './constants';
import {
  starId,
  tldrId,
  computeKeysHash,
  encryptDiffs,
  encryptStars,
  encryptTldrs,
  computeStarsHash,
  computeTldrsHash,
  decryptAndMergeDiffs,
  decryptAndMergeStars,
  decryptAndMergeTldrs,
  decryptKeysBlob,
  reencryptItems,
  buildProfileMetadata,
  buildSyncPayload,
  sortDiffsNewestFirst,
  buildApiKeysRecord
} from './sync-core';

export { starId, tldrId, computeKeysHash, settlePending, buildProfileMetadata, type SyncSnapshot } from './sync-core';

// Re-export shared types from canonical location
export type {
  Diff,
  Star,
  Tldr,
  PendingChanges,
  PendingDeletion,
  ApiKeys,
  ProviderSelections,
  ModelSelections,
  ProfileMigrations,
  EncryptedKeysBlob,
  ResolvedMapping,
  SyncStatus,
  SyncResult,
  ProfileCore
} from '../types/sync';

// Import types for use in this file
import type {
  Diff,
  Star,
  Tldr,
  PendingChanges,
  PendingDeletion,
  ApiKeys,
  EncryptedKeysBlob,
  ResolvedMapping,
  SyncStatus,
  ProfileCore
} from '../types/sync';

export interface Profile extends ProfileCore {
  apiKeys?: ApiKeys;
  salt?: string;
  passwordSalt?: string;
  syncedAt?: string | null;
  createdAt?: string;
  depth: GenerationDepth;
  resolvedMappings?: Record<string, ResolvedMapping>;
  [key: string]: unknown;
}

// Session password management
export function getSyncPassword(): string | null {
  return sessionStorage.getItem(STORAGE_KEYS.SYNC_PASSWORD);
}

export function setSyncPassword(val: string | null): void {
  if (val) {
    sessionStorage.setItem(STORAGE_KEYS.SYNC_PASSWORD, val);
  } else {
    sessionStorage.removeItem(STORAGE_KEYS.SYNC_PASSWORD);
  }
}

// Remembered password management (localStorage, per-profile)
function getRememberedPasswords(): Record<string, string> {
  const stored = localStorage.getItem(STORAGE_KEYS.REMEMBERED_PASSWORDS);
  if (!stored) return {};
  try {
    return JSON.parse(stored);
  } catch {
    return {};
  }
}

function setRememberedPasswords(passwords: Record<string, string>): void {
  localStorage.setItem(STORAGE_KEYS.REMEMBERED_PASSWORDS, JSON.stringify(passwords));
}

export function getRememberedPassword(profileId: string): string | null {
  const passwords = getRememberedPasswords();
  return passwords[profileId] || null;
}

export function setRememberedPassword(profileId: string, password: string): void {
  const passwords = getRememberedPasswords();
  passwords[profileId] = password;
  setRememberedPasswords(passwords);
}

export function clearRememberedPassword(profileId: string): void {
  const passwords = getRememberedPasswords();
  delete passwords[profileId];
  setRememberedPasswords(passwords);
}

export function hasRememberedPassword(profileId: string): boolean {
  const passwords = getRememberedPasswords();
  return profileId in passwords;
}

// Change tracking
export function createEmptyPending(): PendingChanges {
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

/** Configuration for change tracking by type and action */
const CHANGE_HANDLERS = {
  diff: {
    modified: { modifiedKey: 'modifiedDiffs', deletedKey: 'deletedDiffs' },
    deleted: { modifiedKey: 'modifiedDiffs', deletedKey: 'deletedDiffs' }
  },
  star: {
    modified: { modifiedKey: 'modifiedStars', deletedKey: 'deletedStars' },
    deleted: { modifiedKey: 'modifiedStars', deletedKey: 'deletedStars' }
  },
  tldr: {
    modified: { modifiedKey: 'modifiedTldrs', deletedKey: 'deletedTldrs' },
    deleted: { modifiedKey: 'modifiedTldrs', deletedKey: 'deletedTldrs' }
  }
} as const;

type ModifiedKeys = 'modifiedDiffs' | 'modifiedStars' | 'modifiedTldrs';
type DeletedKeys = 'deletedDiffs' | 'deletedStars' | 'deletedTldrs';

/** Normalize any upgraded-from-legacy tombstone list (string[]) to PendingDeletion[] */
function normalizeDeletions(raw: unknown): PendingDeletion[] {
  if (!Array.isArray(raw)) return [];
  const now = new Date().toISOString();
  return raw.map(item => {
    if (typeof item === 'string') return { id: item, deletedAt: now };
    if (item && typeof item === 'object' && 'id' in item && 'deletedAt' in item) {
      return item as PendingDeletion;
    }
    return null;
  }).filter((x): x is PendingDeletion => x !== null);
}

/** Upgrade a legacy pending-changes record to the current shape. Idempotent. */
export function upgradePendingChanges(raw: Partial<PendingChanges> & {
  deletedDiffs?: unknown;
  deletedStars?: unknown;
  deletedTldrs?: unknown;
}): PendingChanges {
  return {
    modifiedDiffs: raw.modifiedDiffs || [],
    modifiedStars: raw.modifiedStars || [],
    modifiedTldrs: raw.modifiedTldrs || [],
    deletedDiffs: normalizeDeletions(raw.deletedDiffs),
    deletedStars: normalizeDeletions(raw.deletedStars),
    deletedTldrs: normalizeDeletions(raw.deletedTldrs),
    profileModified: raw.profileModified || false,
    keysModified: raw.keysModified || false
  };
}

export function trackChange(
  pending: PendingChanges,
  type: 'diff' | 'star' | 'tldr',
  action: 'modified' | 'deleted',
  id: string
): PendingChanges {
  const { modifiedKey, deletedKey } = CHANGE_HANDLERS[type][action];
  const result = { ...pending };

  if (action === 'modified') {
    // Remove from deletions, add to modifications
    result[deletedKey as DeletedKeys] = result[deletedKey as DeletedKeys].filter(d => d.id !== id);
    if (!result[modifiedKey as ModifiedKeys].includes(id)) {
      result[modifiedKey as ModifiedKeys] = [...result[modifiedKey as ModifiedKeys], id];
    }
  } else {
    // Remove from modifications, add to deletions with timestamp
    result[modifiedKey as ModifiedKeys] = result[modifiedKey as ModifiedKeys].filter(i => i !== id);
    const existing = result[deletedKey as DeletedKeys].find(d => d.id === id);
    if (!existing) {
      result[deletedKey as DeletedKeys] = [
        ...result[deletedKey as DeletedKeys],
        { id, deletedAt: new Date().toISOString() }
      ];
    }
  }

  return result;
}

export function hasPendingChanges(pending: PendingChanges | null): boolean {
  if (!pending) return false;
  return pending.profileModified ||
    pending.keysModified ||
    pending.modifiedDiffs.length > 0 ||
    pending.modifiedStars.length > 0 ||
    pending.modifiedTldrs.length > 0 ||
    pending.deletedDiffs.length > 0 ||
    pending.deletedStars.length > 0 ||
    pending.deletedTldrs.length > 0;
}

// API operations

/** Where to send requests. The CLI needs absolute URLs and its own fetch. */
export interface ApiOptions {
  baseUrl?: string;
  fetchFn?: FetchFn;
}

export interface EncryptedRow {
  id: string;
  encrypted_data: string;
}

export interface ServerContent {
  salt?: string;
  diffs: EncryptedRow[];
  stars: EncryptedRow[];
  tldrs: EncryptedRow[];
  diffs_skipped?: boolean;
  stars_skipped?: boolean;
  tldrs_skipped?: boolean;
  diffs_hash?: string | null;
  stars_hash?: string | null;
  tldrs_hash?: string | null;
  keys_hash?: string | null;
  encrypted_api_key?: string;
  keys_skipped?: boolean;
  profile?: {
    name: string;
    languages: string[];
    frameworks: string[];
    tools: string[];
    topics: string[];
    depth: GenerationDepth;
    custom_focus: string | null;
  };
}

/**
 * Check whether the server has changed since this device last synced
 */
export async function checkStatus(profileId: string, profile: Profile): Promise<SyncStatus> {
  try {
    const res = await fetch(`/api/profile/${profileId}/status`);
    if (!res.ok) {
      return { exists: true, error: 'Failed to check sync status' };
    }

    const status = (await res.json()) as SyncStatus;
    const changed = (server: unknown, local: unknown) => (server ?? null) !== (local ?? null);
    return {
      ...status,
      needsSync: status.exists && (
        changed(status.diffs_hash, profile.diffsHash) ||
        changed(status.stars_hash, profile.starsHash) ||
        changed(status.tldrs_hash, profile.tldrsHash) ||
        changed(status.keys_hash, profile.keysHash)
      )
    };
  } catch (e) {
    console.error('Sync status check error:', e);
    return { exists: true, error: 'Network error' };
  }
}

/**
 * Share profile to server (first-time setup)
 */
export async function shareProfile(
  profileId: string,
  profile: Profile,
  password: string,
  opts?: ApiOptions
): Promise<{ passwordSalt: string; salt: string; keysHash: string }> {
  // Build expanded blob: apiKeys + providerSelections + modelSelections + migrations
  const apiKeysRecord = buildApiKeysRecord(profile.apiKeys);
  if (Object.keys(apiKeysRecord).length === 0) throw new Error('Profile missing API key');
  const blob: EncryptedKeysBlob = {
    apiKeys: apiKeysRecord,
    providerSelections: profile.providerSelections,
    modelSelections: profile.modelSelections,
    migrations: profile.migrations
  };

  const { encrypted, salt } = await encryptApiKeys(blob as unknown as Record<string, string>, password);
  const keysHash = await computeKeysHash(profile.apiKeys, profile.providerSelections, profile.modelSelections, profile.migrations);
  const existingPasswordSalt = profile.passwordSalt;
  const passwordHash = await hashPasswordForTransport(password, existingPasswordSalt);

  await postJson(`${opts?.baseUrl ?? ''}/api/profile/create`, {
    id: profileId,
    name: profile.name,
    password_hash: passwordHash,
    encrypted_api_key: encrypted,
    salt,
    keys_hash: keysHash,
    languages: profile.languages,
    frameworks: profile.frameworks,
    tools: profile.tools,
    topics: profile.topics,
    depth: profile.depth,
    custom_focus: profile.customFocus,
  }, opts?.fetchFn);

  const passwordSalt = passwordHash.split(':')[0];
  return { passwordSalt, salt, keysHash };
}

/**
 * Import a shared profile from server.
 * Pass `baseUrl` and `fetchFn` to use from CLI (absolute URLs + custom fetch).
 */
export async function importProfile(
  id: string,
  password: string,
  opts?: ApiOptions
): Promise<{ profile: Profile; diffs: Diff[]; stars: Star[]; tldrs: Tldr[] }> {
  const base = opts?.baseUrl ?? '';
  const fetcher = opts?.fetchFn;

  // First fetch the share info to get the password salt
  const shareData = await fetchJson<{ password_salt?: string }>(
    `${base}/api/share/${id}`, undefined, fetcher
  );

  if (!shareData.password_salt) {
    throw new Error('Profile is missing password data');
  }

  const passwordHash = await hashPasswordForTransport(password, shareData.password_salt);
  const data = await fetchJson<{
    id: string;
    name: string;
    encrypted_api_key: string;
    salt: string;
    languages?: string[];
    frameworks?: string[];
    tools?: string[];
    topics?: string[];
    depth?: GenerationDepth;
    custom_focus?: string;
  }>(`${base}/api/profile/${id}`, { headers: { Authorization: `Bearer ${passwordHash}` } }, fetcher);

  // Decrypt the blob (handles all legacy formats)
  const { apiKeys, providerSelections, modelSelections, migrations } = await decryptKeysBlob(data.encrypted_api_key, password, data.salt);

  const profile: Profile = {
    id: data.id,
    name: data.name,
    apiKeys,
    providerSelections,
    modelSelections: modelSelections as Profile['modelSelections'],
    migrations,
    salt: data.salt,
    passwordSalt: shareData.password_salt,
    languages: data.languages || [],
    frameworks: data.frameworks || [],
    tools: data.tools || [],
    topics: data.topics || [],
    depth: (data.depth as GenerationDepth) || 'standard',
    customFocus: data.custom_focus || '',
    syncedAt: new Date().toISOString(),
  };

  return { profile, diffs: [], stars: [], tldrs: [] };
}

/** Hashes of the server state this device last saw. */
function baseHashes(profile: Profile) {
  return {
    diffs_hash: (profile.diffsHash as string | undefined) ?? null,
    stars_hash: (profile.starsHash as string | undefined) ?? null,
    tldrs_hash: (profile.tldrsHash as string | undefined) ?? null
  };
}

/**
 * Upload pending changes. The server refuses with a 409 ApiError if another device
 * has synced since `profile`'s hashes were stored: download, then try again.
 */
export async function uploadContent(
  profileId: string,
  profile: Profile,
  history: Diff[],
  stars: Star[],
  /** null when this client doesn't keep TLDRs (the CLI) */
  tldrs: Tldr[] | null,
  pending: PendingChanges,
  password: string,
  opts?: ApiOptions
): Promise<{
  uploaded: number;
  diffsHash: string;
  starsHash: string;
  tldrsHash?: string;
  keysHash?: string;
  /** Ids the server refused because they belong to another profile */
  rejected: { diffs: string[]; stars: string[]; tldrs: string[] };
}> {
  const salt = profile.salt;
  if (!salt) throw new Error('Profile missing encryption salt');

  const passwordSalt = profile.passwordSalt;
  if (!passwordSalt) {
    throw new Error('Profile missing password salt - try re-sharing the profile');
  }

  const passwordHash = await hashPasswordForTransport(password, passwordSalt);

  const diffsToUpload = await encryptDiffs(history, new Set(pending.modifiedDiffs), password, salt);
  const starsToUpload = await encryptStars(stars, new Set(pending.modifiedStars), password, salt);
  const tldrsToUpload = tldrs ? await encryptTldrs(tldrs, new Set(pending.modifiedTldrs), password, salt) : [];

  // Compute hashes over plaintext content for deterministic comparison
  const diffsHash = await computeContentHash(history);
  const starsHash = await computeStarsHash(stars);
  const tldrsHash = tldrs ? await computeTldrsHash(tldrs) : undefined;

  // Include profile data if modified
  const profileData = pending.profileModified ? buildProfileMetadata(profile) : undefined;

  // Re-encrypt and include keys blob if keys/providers changed
  let encryptedApiKey: string | undefined;
  let keysHash: string | undefined;
  if (pending.keysModified) {
    const blob: EncryptedKeysBlob = {
      apiKeys: buildApiKeysRecord(profile.apiKeys),
      providerSelections: profile.providerSelections,
      modelSelections: profile.modelSelections,
      migrations: profile.migrations
    };
    encryptedApiKey = await encryptData(blob, password, salt);
    keysHash = await computeKeysHash(profile.apiKeys, profile.providerSelections, profile.modelSelections, profile.migrations);
  }

  const { tldrs_hash, ...base } = baseHashes(profile);
  const response = await postJson<{ rejected?: { diffs: string[]; stars: string[]; tldrs: string[] } }>(
    `${opts?.baseUrl ?? ''}/api/profile/${profileId}/sync`,
    buildSyncPayload({
      passwordHash,
      base: tldrs ? { ...base, tldrs_hash } : base,
      diffs: diffsToUpload,
      deletedDiffIds: pending.deletedDiffs.map(d => d.id),
      diffsHash,
      starsHash,
      tldrsHash,
      stars: starsToUpload,
      deletedStarIds: pending.deletedStars.map(d => d.id),
      tldrs: tldrsToUpload,
      deletedTldrIds: pending.deletedTldrs.map(d => d.id),
      encryptedApiKey,
      keysHash,
      profile: profileData
    }),
    opts?.fetchFn
  );

  const uploaded = pending.modifiedDiffs.length + pending.modifiedStars.length +
    pending.modifiedTldrs.length +
    pending.deletedDiffs.length + pending.deletedStars.length +
    pending.deletedTldrs.length;

  return {
    uploaded, diffsHash, starsHash, tldrsHash, keysHash,
    rejected: response?.rejected ?? { diffs: [], stars: [], tldrs: [] }
  };
}

/** Fetch encrypted content, leaving out collections that haven't changed since the last sync. */
export async function fetchContent(
  profileId: string,
  profile: Profile,
  password: string,
  opts?: ApiOptions & { all?: boolean }
): Promise<ServerContent> {
  if (!profile.passwordSalt) {
    throw new Error('Profile missing password salt - try re-importing the profile');
  }
  return postJson<ServerContent>(`${opts?.baseUrl ?? ''}/api/profile/${profileId}/content`, {
    password_hash: await hashPasswordForTransport(password, profile.passwordSalt),
    ...(!opts?.all && {
      diffs_hash: profile.diffsHash,
      stars_hash: profile.starsHash,
      tldrs_hash: profile.tldrsHash,
      keys_hash: profile.keysHash
    })
  }, opts?.fetchFn);
}

export interface MergedContent {
  downloaded: number;
  diffs: Diff[];
  stars: Star[];
  tldrs: Tldr[];
  /** The server's hashes, to send as the base of the next upload */
  diffsHash?: string;
  starsHash?: string;
  tldrsHash?: string;
  keysHash?: string;
  profileUpdates?: Partial<Profile>;
  remainingPending: PendingChanges;
  salt: string;
  decryptionErrors: number;
}

/** Merge fetched content into local content. Does no I/O, so it can be repeated if local content changes meanwhile. */
export async function mergeContent(
  data: ServerContent,
  profile: Profile,
  local: { history: Diff[]; stars: Star[]; tldrs: Tldr[] },
  pending: PendingChanges,
  password: string
): Promise<MergedContent> {
  const salt = data.salt || profile.salt!;
  let profileUpdates: Partial<Profile> | undefined;

  if (data.profile && !pending.profileModified) {
    profileUpdates = {
      name: data.profile.name,
      languages: data.profile.languages,
      frameworks: data.profile.frameworks,
      tools: data.profile.tools,
      topics: data.profile.topics,
      depth: data.profile.depth,
      customFocus: data.profile.custom_focus ?? '',
    };
  }

  // With no unsent key changes here, the server's settings are the latest. Take them
  // whole: merging would bring back keys and choices removed on another device.
  if (data.encrypted_api_key && !pending.keysModified) {
    try {
      const remote = await decryptKeysBlob(data.encrypted_api_key, password, salt);
      profileUpdates = {
        ...profileUpdates,
        apiKeys: buildApiKeysRecord(remote.apiKeys as ApiKeys) as ApiKeys,
        providerSelections: remote.providerSelections,
        modelSelections: remote.modelSelections ?? profile.modelSelections,
        migrations: { ...profile.migrations, ...remote.migrations }
      };
    } catch (e) {
      console.error('Failed to decrypt keys blob:', e);
    }
  }

  let downloaded = 0;
  let decryptionErrors = 0;
  const remainingPending: PendingChanges = {
    ...pending,
    modifiedDiffs: [...pending.modifiedDiffs],
    modifiedStars: [...pending.modifiedStars],
    modifiedTldrs: [...pending.modifiedTldrs]
  };

  // A row the server has but nobody can read gets replaced by the local copy, if there is one
  const repair = (failedIds: string[], localIds: string[], modified: string[]) => {
    const have = new Set(localIds);
    for (const id of failedIds) if (have.has(id) && !modified.includes(id)) modified.push(id);
  };

  let diffs = [...local.history];
  if (!data.diffs_skipped) {
    const result = await decryptAndMergeDiffs(data.diffs, local.history, pending, password, salt);
    diffs = result.merged;
    downloaded += result.downloaded;
    decryptionErrors += result.errors;
    remainingPending.deletedDiffs = result.remainingDeletions;
    repair(result.failedIds, diffs.map(d => d.id), remainingPending.modifiedDiffs);
  }

  let stars = [...local.stars];
  if (!data.stars_skipped) {
    const result = await decryptAndMergeStars(data.stars, local.stars, pending, password, salt);
    stars = result.merged;
    downloaded += result.downloaded;
    decryptionErrors += result.errors;
    remainingPending.deletedStars = result.remainingDeletions;
    repair(result.failedIds, stars.map(s => starId(s)), remainingPending.modifiedStars);
  }

  let tldrs = [...local.tldrs];
  if (!data.tldrs_skipped && data.tldrs_hash === null) {
    // No device has uploaded TLDRs yet, so the ones here aren't deletions: send them
    remainingPending.modifiedTldrs = [...new Set([...pending.modifiedTldrs, ...tldrs.map(t => tldrId(t))])];
  } else if (!data.tldrs_skipped) {
    const result = await decryptAndMergeTldrs(data.tldrs || [], local.tldrs, pending, password, salt);
    tldrs = result.merged;
    downloaded += result.downloaded;
    decryptionErrors += result.errors;
    remainingPending.deletedTldrs = result.remainingDeletions;
    repair(result.failedIds, tldrs.map(t => tldrId(t)), remainingPending.modifiedTldrs);
  }
  if (decryptionErrors > 0) console.error(`Failed to decrypt ${decryptionErrors} synced item(s)`);

  // When a diff was deleted server-side, its cascaded TLDRs are also gone — drop
  // local TLDRs that reference a diff no longer present.
  const diffIds = new Set(diffs.map(d => d.id));
  tldrs = tldrs.filter(t => diffIds.has(t.diff_id));

  sortDiffsNewestFirst(diffs);

  return {
    downloaded,
    diffs,
    stars,
    tldrs,
    diffsHash: data.diffs_hash ?? undefined,
    starsHash: data.stars_hash ?? undefined,
    tldrsHash: data.tldrs_hash ?? undefined,
    keysHash: data.keys_hash ?? undefined,
    salt,
    decryptionErrors,
    profileUpdates,
    remainingPending
  };
}

/**
 * Change the sync password: fetch everything on the server, re-encrypt it, and
 * replace it in one request. Local changes that haven't been uploaded stay pending.
 */
export async function updatePassword(
  profileId: string,
  profile: Profile,
  oldPassword: string,
  newPassword: string,
  opts?: ApiOptions
): Promise<{ passwordSalt: string; salt: string; failed: { diffs: string[]; stars: string[]; tldrs: string[] } }> {
  if (!profile.passwordSalt) throw new Error('Profile missing password salt');

  // Hash new password (generates new password salt)
  const newPasswordHash = await hashPasswordForTransport(newPassword);

  for (let attempt = 1; ; attempt++) {
    const server = await fetchContent(profileId, profile, oldPassword, { ...opts, all: true });
    if (!server.salt || !server.encrypted_api_key) throw new Error('Profile missing encryption data');

    const from = { password: oldPassword, salt: server.salt };
    const to = { password: newPassword, salt: uint8ToBase64(crypto.getRandomValues(new Uint8Array(16))) };

    const keys: EncryptedKeysBlob = await decryptKeysBlob(server.encrypted_api_key, from.password, from.salt);
    const diffs = await reencryptItems(server.diffs, from, to);
    const stars = await reencryptItems(server.stars, from, to);
    const tldrs = await reencryptItems(server.tldrs, from, to);

    try {
      await postJson(`${opts?.baseUrl ?? ''}/api/profile/${profileId}/password`, {
        old_password_hash: await hashPasswordForTransport(oldPassword, profile.passwordSalt),
        new_password_hash: newPasswordHash,
        new_encrypted_api_key: await encryptData(keys, to.password, to.salt),
        new_salt: to.salt,
        base: { diffs_hash: server.diffs_hash, stars_hash: server.stars_hash, tldrs_hash: server.tldrs_hash },
        diffs: diffs.items,
        stars: stars.items,
        tldrs: tldrs.items
      }, opts?.fetchFn);
    } catch (e) {
      // Another device synced in between: start again from what's there now
      if (e instanceof ApiError && e.status === 409 && attempt < 3) continue;
      throw e;
    }

    return {
      passwordSalt: newPasswordHash.split(':')[0],
      salt: to.salt,
      failed: { diffs: diffs.failedIds, stars: stars.failedIds, tldrs: tldrs.failedIds }
    };
  }
}

/**
 * Delete a profile from the server (removes all synced data)
 */
export async function deleteProfileFromServer(
  profileId: string,
  password: string,
  passwordSalt: string,
  opts?: ApiOptions
): Promise<void> {
  const passwordHash = await hashPasswordForTransport(password, passwordSalt);
  await fetchJson(`${opts?.baseUrl ?? ''}/api/profile/${profileId}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${passwordHash}` }
  }, opts?.fetchFn);
}

/**
 * Pure data-transform functions shared by both web (lib/utils/sync.ts) and CLI (cli/sync.ts).
 * No I/O — no fetch, no storage, no DOM.
 */
import { encryptData, decryptData, decryptApiKeys, uint8ToBase64, computeContentHash } from './crypto';
import type {
  Diff,
  PendingChanges,
  PendingDeletion,
  EncryptedKeysBlob,
  ProviderSelections,
  ModelSelections,
  ProfileMigrations,
  ApiKeys,
  ProfileCore,
  Star,
  Tldr
} from '../types/sync';

// Compute deterministic star ID from its semantic identity
export function starId(star: Star): string;
export function starId(diffId: string, pIndex: number): string;
export function starId(starOrDiffId: Star | string, pIndex?: number): string {
  if (typeof starOrDiffId === 'string') {
    return `${starOrDiffId}:${pIndex}`;
  }
  return `${starOrDiffId.diff_id}:${starOrDiffId.p_index}`;
}

/** Compute deterministic TLDR ID (same shape as stars — "diffId:pIndex"). */
export function tldrId(tldr: Tldr): string;
export function tldrId(diffId: string, pIndex: number): string;
export function tldrId(tldrOrDiffId: Tldr | string, pIndex?: number): string {
  if (typeof tldrOrDiffId === 'string') {
    return `${tldrOrDiffId}:${pIndex}`;
  }
  return `${tldrOrDiffId.diff_id}:${tldrOrDiffId.p_index}`;
}

/** Helper: build a Set of ids from a PendingDeletion[] list. */
function deletedIdSet(deletions: PendingDeletion[]): Set<string> {
  return new Set(deletions.map(d => d.id));
}

/** Helper: find the deletion timestamp for a given id, or null. */
function findDeletedAt(deletions: PendingDeletion[], id: string): string | null {
  const match = deletions.find(d => d.id === id);
  return match ? match.deletedAt : null;
}

/** Encrypt diffs that are in the pending-modified set (or all diffs if modifiedIds is null). */
export async function encryptDiffs(
  diffs: Diff[],
  modifiedIds: Set<string> | null,
  password: string,
  salt: string
): Promise<{ id: string; encrypted_data: string }[]> {
  const result: { id: string; encrypted_data: string }[] = [];
  for (const diff of diffs) {
    if (modifiedIds && !modifiedIds.has(diff.id)) continue;
    if (diff.isPublic) {
      const { isPublic, ...diffData } = diff;
      result.push({ id: diff.id, encrypted_data: JSON.stringify(diffData) });
    } else {
      const encrypted = await encryptData(diff, password, salt);
      result.push({ id: diff.id, encrypted_data: encrypted });
    }
  }
  return result;
}

export interface MergeResult<T> {
  merged: T[];
  downloaded: number;
  errors: number;
  /** Server rows that couldn't be decrypted. Any local copy is kept. */
  failedIds: string[];
  remainingDeletions: PendingDeletion[];
}

/** Decrypt server diffs (public/private detection), merge with local respecting pending changes.
 *  A diff pending deletion here is still on the server until the next upload, so it is
 *  left out and its tombstone kept. */
export async function decryptAndMergeDiffs(
  serverDiffs: { id: string; encrypted_data: string }[],
  localDiffs: Diff[],
  pending: PendingChanges,
  password: string,
  salt: string
): Promise<MergeResult<Diff>> {
  const pendingDeletedDiffsSet = deletedIdSet(pending.deletedDiffs);
  const pendingModifiedDiffs = new Set(pending.modifiedDiffs);
  const serverDiffIds = new Set<string>();
  const failedIds: string[] = [];
  let merged = [...localDiffs];
  let downloaded = 0;

  for (const encryptedDiff of serverDiffs) {
    serverDiffIds.add(encryptedDiff.id);
    if (pendingDeletedDiffsSet.has(encryptedDiff.id)) continue;
    try {
      let diff: Diff;
      if (encryptedDiff.encrypted_data.startsWith('{')) {
        diff = JSON.parse(encryptedDiff.encrypted_data) as Diff;
        diff.isPublic = true;
      } else {
        diff = await decryptData(encryptedDiff.encrypted_data, password, salt) as Diff;
        diff.isPublic = false;
      }

      const existingIdx = merged.findIndex(d => d.id === encryptedDiff.id);
      if (existingIdx === -1) {
        merged.push(diff);
        downloaded++;
      } else if (!pendingModifiedDiffs.has(encryptedDiff.id)) {
        // Server wins for non-locally-modified diffs (update isPublic at minimum)
        merged[existingIdx] = { ...merged[existingIdx], isPublic: diff.isPublic };
      }
    } catch {
      failedIds.push(encryptedDiff.id);
    }
  }

  // Remove diffs deleted on server (unless locally modified or pending delete)
  merged = merged.filter(d =>
    serverDiffIds.has(d.id) || pendingDeletedDiffsSet.has(d.id) || pendingModifiedDiffs.has(d.id)
  );

  return { merged, downloaded, errors: failedIds.length, failedIds, remainingDeletions: pending.deletedDiffs };
}

/** Encrypt stars that are in the pending-modified set (or all stars if modifiedIds is null). */
export async function encryptStars(
  stars: Star[],
  modifiedIds: Set<string> | null,
  password: string,
  salt: string
): Promise<{ id: string; encrypted_data: string }[]> {
  const result: { id: string; encrypted_data: string }[] = [];
  for (const star of stars) {
    const id = starId(star);
    if (modifiedIds && !modifiedIds.has(id)) continue;
    const encrypted = await encryptData(star, password, salt);
    result.push({ id, encrypted_data: encrypted });
  }
  return result;
}

/** Compute a deterministic hash over stars (with IDs added for consistency). */
export async function computeStarsHash(stars: Star[]): Promise<string> {
  const starsWithIds = stars.map(s => ({ ...s, id: starId(s) }));
  return computeContentHash(starsWithIds);
}

/** Decrypt server stars, merge with local respecting pending changes.
 *  A star pending deletion here stays deleted, unless another device added it back after
 *  our deletion. */
export async function decryptAndMergeStars(
  serverStars: { id: string; encrypted_data: string }[],
  localStars: Star[],
  pending: PendingChanges,
  password: string,
  salt: string
): Promise<MergeResult<Star>> {
  const pendingDeletedStarsSet = deletedIdSet(pending.deletedStars);
  const pendingModifiedStars = new Set(pending.modifiedStars);
  const serverStarIds = new Set<string>();
  const failedIds: string[] = [];
  const staleTombstones = new Set<string>();
  let merged = [...localStars];
  let downloaded = 0;

  for (const encryptedStar of serverStars) {
    serverStarIds.add(encryptedStar.id);
    try {
      const star = await decryptData(encryptedStar.encrypted_data, password, salt) as Star;

      const deletedAt = findDeletedAt(pending.deletedStars, encryptedStar.id);
      if (deletedAt) {
        if (!(star.added_at > deletedAt)) continue;
        staleTombstones.add(encryptedStar.id);
      }

      const existingIdx = merged.findIndex(s => starId(s) === encryptedStar.id);
      if (existingIdx === -1) {
        merged.push(star);
        downloaded++;
      }
    } catch {
      failedIds.push(encryptedStar.id);
    }
  }

  // Remove stars deleted on server (keep pending-deleted and pending-modified as-is)
  merged = merged.filter(s => {
    const id = starId(s);
    return serverStarIds.has(id) || pendingDeletedStarsSet.has(id) || pendingModifiedStars.has(id);
  });

  const remainingDeletions = pending.deletedStars.filter(d => !staleTombstones.has(d.id));

  return { merged, downloaded, errors: failedIds.length, failedIds, remainingDeletions };
}

/** Encrypt TLDRs that are in the pending-modified set (or all TLDRs if modifiedIds is null). */
export async function encryptTldrs(
  tldrs: Tldr[],
  modifiedIds: Set<string> | null,
  password: string,
  salt: string
): Promise<{ id: string; encrypted_data: string }[]> {
  const result: { id: string; encrypted_data: string }[] = [];
  for (const tldr of tldrs) {
    const id = tldrId(tldr);
    if (modifiedIds && !modifiedIds.has(id)) continue;
    const encrypted = await encryptData(tldr, password, salt);
    result.push({ id, encrypted_data: encrypted });
  }
  return result;
}

/** Compute a deterministic hash over TLDRs (with IDs added for consistency). */
export async function computeTldrsHash(tldrs: Tldr[]): Promise<string> {
  const tldrsWithIds = tldrs.map(t => ({ ...t, id: tldrId(t) }));
  return computeContentHash(tldrsWithIds);
}

/** Decrypt server TLDRs, merge with local respecting pending changes.
 *  Uses last-write-wins by `updated_at` for conflicts. Tombstones are reconciled by comparing
 *  the server's `updated_at` against the local `deletedAt`: if the server entry is newer, the
 *  tombstone is stale and gets dropped — we accept the server's TLDR. */
export async function decryptAndMergeTldrs(
  serverTldrs: { id: string; encrypted_data: string }[],
  localTldrs: Tldr[],
  pending: PendingChanges,
  password: string,
  salt: string
): Promise<MergeResult<Tldr>> {
  const pendingDeletedTldrsSet = deletedIdSet(pending.deletedTldrs);
  const pendingModifiedTldrs = new Set(pending.modifiedTldrs);
  const serverTldrIds = new Set<string>();
  const failedIds: string[] = [];
  const staleTombstones = new Set<string>();
  let merged = [...localTldrs];
  let downloaded = 0;

  for (const encryptedTldr of serverTldrs) {
    serverTldrIds.add(encryptedTldr.id);
    try {
      const tldr = await decryptData(encryptedTldr.encrypted_data, password, salt) as Tldr;
      const serverUpdatedAt = tldr.updated_at || tldr.created_at || '';

      if (pendingDeletedTldrsSet.has(encryptedTldr.id)) {
        const deletedAt = findDeletedAt(pending.deletedTldrs, encryptedTldr.id);
        // If server's updated_at is newer than our tombstone, tombstone is stale — accept server's TLDR
        if (deletedAt && serverUpdatedAt > deletedAt) {
          staleTombstones.add(encryptedTldr.id);
          const existingIdx = merged.findIndex(t => tldrId(t) === encryptedTldr.id);
          if (existingIdx === -1) {
            merged.push(tldr);
            downloaded++;
          } else {
            merged[existingIdx] = tldr;
          }
        }
        // Otherwise: keep the tombstone; upload phase will delete the stale server row
        continue;
      }

      const existingIdx = merged.findIndex(t => tldrId(t) === encryptedTldr.id);
      if (existingIdx === -1) {
        if (!pendingModifiedTldrs.has(encryptedTldr.id)) {
          merged.push(tldr);
          downloaded++;
        }
      } else if (!pendingModifiedTldrs.has(encryptedTldr.id)) {
        // Last-write-wins by updated_at
        const local = merged[existingIdx];
        const localUpdatedAt = local.updated_at || local.created_at || '';
        if (serverUpdatedAt > localUpdatedAt) {
          merged[existingIdx] = tldr;
        }
      }
    } catch {
      failedIds.push(encryptedTldr.id);
    }
  }

  // Remove TLDRs deleted on server (keep pending-deleted and pending-modified)
  merged = merged.filter(t => {
    const id = tldrId(t);
    return serverTldrIds.has(id) || pendingDeletedTldrsSet.has(id) || pendingModifiedTldrs.has(id);
  });

  const remainingDeletions = pending.deletedTldrs.filter(d => !staleTombstones.has(d.id));

  return { merged, downloaded, errors: failedIds.length, failedIds, remainingDeletions };
}

/**
 * Re-encrypt rows for a new password. Works on the server's own copy, so nothing
 * another device added is lost. Public diffs are plaintext and pass through.
 * Rows that can't be read are left out: the new password wouldn't open them either.
 */
export async function reencryptItems(
  items: { id: string; encrypted_data: string }[],
  from: { password: string; salt: string },
  to: { password: string; salt: string }
): Promise<{ items: { id: string; encrypted_data: string }[]; failedIds: string[] }> {
  const result: { id: string; encrypted_data: string }[] = [];
  const failedIds: string[] = [];
  for (const { id, encrypted_data } of items) {
    if (encrypted_data.startsWith('{')) {
      result.push({ id, encrypted_data });
      continue;
    }
    try {
      const data = await decryptData(encrypted_data, from.password, from.salt);
      result.push({ id, encrypted_data: await encryptData(data, to.password, to.salt) });
    } catch {
      failedIds.push(id);
    }
  }
  return { items: result, failedIds };
}

/** Content an upload was made from, or what it looks like now. */
export interface SyncSnapshot {
  history: Diff[];
  stars: Star[];
  tldrs: Tldr[];
  /** Serialised profile details and key settings */
  profile: string;
  keys: string;
}

/**
 * What is still pending after an upload. An item is done only if it is the same now
 * as when it was sent: anything changed while the request was running stays pending.
 */
export function settlePending(
  uploaded: PendingChanges,
  before: SyncSnapshot,
  current: PendingChanges,
  after: SyncSnapshot,
  rejected: { diffs: string[]; stars: string[]; tldrs: string[] }
): PendingChanges {
  const modified = <T>(sent: string[], now: string[], old: T[], latest: T[], idOf: (item: T) => string, refused: string[]) => {
    const wasSent = new Set(sent);
    const find = (items: T[], id: string) => JSON.stringify(items.find(item => idOf(item) === id));
    return now.filter(id => !wasSent.has(id) || refused.includes(id) || find(old, id) !== find(latest, id));
  };
  const deleted = (sent: PendingDeletion[], now: PendingDeletion[]) =>
    now.filter(d => !sent.some(s => s.id === d.id && s.deletedAt === d.deletedAt));

  return {
    modifiedDiffs: modified(uploaded.modifiedDiffs, current.modifiedDiffs, before.history, after.history, d => d.id, rejected.diffs),
    modifiedStars: modified(uploaded.modifiedStars, current.modifiedStars, before.stars, after.stars, s => starId(s), rejected.stars),
    modifiedTldrs: modified(uploaded.modifiedTldrs, current.modifiedTldrs, before.tldrs, after.tldrs, t => tldrId(t), rejected.tldrs),
    deletedDiffs: deleted(uploaded.deletedDiffs, current.deletedDiffs),
    deletedStars: deleted(uploaded.deletedStars, current.deletedStars),
    deletedTldrs: deleted(uploaded.deletedTldrs, current.deletedTldrs),
    profileModified: !!current.profileModified && !(uploaded.profileModified && before.profile === after.profile),
    keysModified: !!current.keysModified && !(uploaded.keysModified && before.keys === after.keys)
  };
}

/** Most diffs kept per profile, not counting older ones with stars on them. */
export const MAX_DIFFS = 50;

/** Split a newest-first history into what to keep and what has aged out. */
export function capHistory(history: Diff[], stars: Star[]): { kept: Diff[]; evicted: Diff[] } {
  const starred = new Set(stars.map(s => s.diff_id));
  const kept: Diff[] = [];
  const evicted: Diff[] = [];
  history.forEach((diff, i) => (i < MAX_DIFFS || starred.has(diff.id) ? kept : evicted).push(diff));
  return { kept, evicted };
}

/** Decrypt an encrypted keys blob, handling new and legacy formats.
 *  Format 1 (newest): EncryptedKeysBlob JSON { apiKeys, providerSelections }
 *  Format 2: Record<string, string> JSON { anthropic: "sk-...", ... }
 *  Format 3 (oldest): raw API key string (single Anthropic key)
 */
export async function decryptKeysBlob(
  encryptedApiKey: string,
  password: string,
  salt: string
): Promise<{ apiKeys: Record<string, string>; providerSelections: ProviderSelections; modelSelections?: ModelSelections; migrations?: ProfileMigrations }> {
  try {
    const decrypted = await decryptData<EncryptedKeysBlob | Record<string, string>>(
      encryptedApiKey, password, salt
    );

    if (decrypted && typeof decrypted === 'object' && 'apiKeys' in decrypted) {
      const blob = decrypted as EncryptedKeysBlob;
      return {
        apiKeys: blob.apiKeys,
        providerSelections: blob.providerSelections || {},
        modelSelections: blob.modelSelections || undefined,
        migrations: blob.migrations || undefined
      };
    }

    // Legacy format 2: Record<string, string> (just API keys)
    const apiKeys = decrypted as Record<string, string>;
    return {
      apiKeys,
      providerSelections: inferProviderSelections(apiKeys)
    };
  } catch {
    // Legacy format 3: raw string — fall back to decryptApiKeys
    const apiKeys = await decryptApiKeys(encryptedApiKey, salt, password);
    return {
      apiKeys,
      providerSelections: inferProviderSelections(apiKeys)
    };
  }
}

/** Infer provider selections from available API keys (legacy fallback). */
export function inferProviderSelections(apiKeys: Record<string, string>): ProviderSelections {
  const selections: ProviderSelections = {};
  if (apiKeys.anthropic) {
    selections.search = 'anthropic';
    selections.curation = 'anthropic';
    selections.synthesis = 'anthropic';
  } else if (apiKeys.openai) {
    selections.search = 'openai';
    selections.curation = 'openai';
    selections.synthesis = 'openai';
  } else if (apiKeys.deepseek) {
    selections.curation = 'deepseek';
    selections.synthesis = 'deepseek';
  } else if (apiKeys.gemini) {
    selections.curation = 'gemini';
    selections.synthesis = 'gemini';
  }
  if (apiKeys.serper) {
    selections.search = 'serper';
  } else if (apiKeys.perplexity) {
    selections.search = 'perplexity';
  }
  return selections;
}

/** Build profile metadata object for upload. */
export function buildProfileMetadata(profile: ProfileCore): {
  name: string;
  languages: string[] | undefined;
  frameworks: string[] | undefined;
  tools: string[] | undefined;
  topics: string[] | undefined;
  depth: string;
  custom_focus: string;
} {
  return {
    name: profile.name,
    languages: profile.languages,
    frameworks: profile.frameworks,
    tools: profile.tools,
    topics: profile.topics,
    depth: String(profile.depth),
    custom_focus: profile.customFocus
  };
}

/** Construct the sync POST body. */
export function buildSyncPayload(opts: {
  passwordHash: string;
  /** Server hashes these changes are based on */
  base?: { diffs_hash?: string | null; stars_hash?: string | null; tldrs_hash?: string | null };
  diffs: { id: string; encrypted_data: string }[];
  deletedDiffIds: string[];
  diffsHash: string;
  starsHash: string;
  tldrsHash?: string;
  stars?: { id: string; encrypted_data: string }[];
  deletedStarIds?: string[];
  tldrs?: { id: string; encrypted_data: string }[];
  deletedTldrIds?: string[];
  encryptedApiKey?: string;
  keysHash?: string;
  profile?: ReturnType<typeof buildProfileMetadata>;
}): Record<string, unknown> {
  return {
    password_hash: opts.passwordHash,
    base: opts.base,
    diffs: opts.diffs,
    stars: opts.stars || [],
    tldrs: opts.tldrs || [],
    deleted_diff_ids: opts.deletedDiffIds,
    deleted_star_ids: opts.deletedStarIds || [],
    deleted_tldr_ids: opts.deletedTldrIds || [],
    diffs_hash: opts.diffsHash,
    stars_hash: opts.starsHash,
    tldrs_hash: opts.tldrsHash,
    encrypted_api_key: opts.encryptedApiKey,
    keys_hash: opts.keysHash,
    profile: opts.profile
  };
}

/** Sort diffs newest first by generated_at. */
export function sortDiffsNewestFirst<T extends { generated_at: string }>(diffs: T[]): T[] {
  return diffs.sort((a, b) =>
    new Date(b.generated_at).getTime() - new Date(a.generated_at).getTime()
  );
}

/** Build the filtered apiKeys record (non-empty values only) for encryption. */
export function buildApiKeysRecord(apiKeys?: ApiKeys): Record<string, string> {
  const record: Record<string, string> = {};
  if (apiKeys) {
    Object.entries(apiKeys).forEach(([key, value]) => {
      if (value) record[key] = value;
    });
  }
  return record;
}

/** Compute a deterministic hash over API keys and provider selections. */
export async function computeKeysHash(
  apiKeys?: ApiKeys,
  providerSelections?: ProviderSelections,
  modelSelections?: ModelSelections,
  migrations?: ProfileMigrations
): Promise<string> {
  const payload = {
    apiKeys: apiKeys ? Object.fromEntries(
      Object.entries(apiKeys).filter(([, v]) => v).sort()
    ) : {},
    providerSelections: providerSelections ? Object.fromEntries(
      Object.entries(providerSelections).filter(([, v]) => v != null).sort()
    ) : {},
    modelSelections: modelSelections ? Object.fromEntries(
      Object.entries(modelSelections).filter(([, v]) => v != null).sort()
    ) : {},
    migrations: migrations ? Object.fromEntries(
      Object.entries(migrations).filter(([, v]) => v).sort()
    ) : {}
  };
  const data = new TextEncoder().encode(JSON.stringify(payload));
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  return uint8ToBase64(new Uint8Array(hashBuffer));
}

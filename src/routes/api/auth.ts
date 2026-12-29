/**
 * Shared authentication and rate limiting utilities
 */

import type { ProfileRow } from './types';
import { RATE_LIMIT } from './types';
import { json } from './http';

const PBKDF2_ITERATIONS = 100_000;
const SERVER_SALT_BYTES = 16;
const DERIVED_KEY_BYTES = 32;

/**
 * Timing-safe string comparison to prevent timing attacks
 */
export function timingSafeEqual(a: string, b: string): boolean {
	if (a.length !== b.length) return false;
	let result = 0;
	for (let i = 0; i < a.length; i++) {
		result |= a.charCodeAt(i) ^ b.charCodeAt(i);
	}
	return result === 0;
}

/**
 * Check if a stored hash uses the legacy v1 format (no prefix)
 */
export function isLegacyHash(storedHash: string): boolean {
	return !storedHash.startsWith('v2:');
}

/**
 * Extract the client-side salt from a transport hash (clientSalt:base64digest)
 */
export function extractClientSalt(transportHash: string): string | null {
	const colonIdx = transportHash.indexOf(':');
	if (colonIdx === -1) return null;
	return transportHash.substring(0, colonIdx);
}

/**
 * Hash a transport hash server-side using PBKDF2
 * Returns v2:serverSalt:base64(derivedKey)
 */
export async function hashPasswordServer(transportHash: string): Promise<string> {
	const serverSalt = crypto.getRandomValues(new Uint8Array(SERVER_SALT_BYTES));
	const encoder = new TextEncoder();

	const keyMaterial = await crypto.subtle.importKey(
		'raw',
		encoder.encode(transportHash),
		'PBKDF2',
		false,
		['deriveBits']
	);

	const derivedBits = await crypto.subtle.deriveBits(
		{
			name: 'PBKDF2',
			salt: serverSalt,
			iterations: PBKDF2_ITERATIONS,
			hash: 'SHA-256'
		},
		keyMaterial,
		DERIVED_KEY_BYTES * 8
	);

	const serverSaltB64 = btoa(String.fromCharCode(...serverSalt));
	const derivedKeyB64 = btoa(String.fromCharCode(...new Uint8Array(derivedBits)));

	return `v2:${serverSaltB64}:${derivedKeyB64}`;
}

/**
 * Verify a password against a stored hash (supports both v1 and v2 formats)
 * Returns { valid, legacy } where legacy indicates the hash should be upgraded
 */
export async function verifyPasswordHash(
	storedHash: string,
	transportHash: string
): Promise<{ valid: boolean; legacy: boolean }> {
	if (isLegacyHash(storedHash)) {
		// v1: direct comparison of transport hash
		return { valid: timingSafeEqual(storedHash, transportHash), legacy: true };
	}

	// v2: parse v2:serverSalt:derivedKey
	const parts = storedHash.split(':');
	if (parts.length !== 3 || parts[0] !== 'v2') {
		return { valid: false, legacy: false };
	}

	const serverSaltB64 = parts[1];
	const storedKeyB64 = parts[2];

	const serverSalt = Uint8Array.from(atob(serverSaltB64), (c) => c.charCodeAt(0));
	const encoder = new TextEncoder();

	const keyMaterial = await crypto.subtle.importKey(
		'raw',
		encoder.encode(transportHash),
		'PBKDF2',
		false,
		['deriveBits']
	);

	const derivedBits = await crypto.subtle.deriveBits(
		{
			name: 'PBKDF2',
			salt: serverSalt,
			iterations: PBKDF2_ITERATIONS,
			hash: 'SHA-256'
		},
		keyMaterial,
		DERIVED_KEY_BYTES * 8
	);

	const derivedKeyB64 = btoa(String.fromCharCode(...new Uint8Array(derivedBits)));

	return { valid: timingSafeEqual(storedKeyB64, derivedKeyB64), legacy: false };
}

/** Parse a datetime string as UTC (handles both SQLite's '2026-03-20 12:00:00' and ISO '2026-03-20T12:00:00Z') */
function parseUtc(datetime: string): number {
	if (datetime.endsWith('Z') || datetime.includes('+')) return new Date(datetime).getTime();
	return new Date(datetime.replace(' ', 'T') + 'Z').getTime();
}

function lockedResponse(remainingSeconds: number): Response {
	return json(
		{ error: 'Account locked. Try again later.', locked: true, retry_after_seconds: remainingSeconds },
		429
	);
}

/**
 * Count an attempt before checking its password, in a single statement. Checking
 * takes a while, so counting afterwards would let any number of parallel guesses
 * through before the first failure was recorded.
 * Returns the attempt's number, or null when no attempts are left.
 */
async function reserveAttempt(db: D1Database, profileId: string): Promise<number | null> {
	const idle = `(last_failed_at IS NULL OR last_failed_at < datetime('now', '-${RATE_LIMIT.ATTEMPT_WINDOW_MINUTES} minutes'))`;
	const row = await db
		.prepare(
			`UPDATE profiles
			SET failed_attempts = CASE WHEN ${idle} THEN 1 ELSE COALESCE(failed_attempts, 0) + 1 END,
				last_failed_at = datetime('now')
			WHERE id = ?1
				AND (lockout_until IS NULL OR datetime(lockout_until) <= datetime('now'))
				AND (${idle} OR COALESCE(failed_attempts, 0) < ?2)
			RETURNING failed_attempts`
		)
		.bind(profileId, RATE_LIMIT.MAX_ATTEMPTS)
		.first<{ failed_attempts: number }>();
	return row?.failed_attempts ?? null;
}

/**
 * Verify password and handle rate limiting
 * Returns { error: null, legacy: boolean } if valid, or { error: Response } if there's an error
 */
export async function verifyPassword(
	db: D1Database,
	profile: ProfileRow,
	profileId: string,
	passwordHash: string
): Promise<{ error: Response; legacy?: undefined } | { error: null; legacy: boolean }> {
	const lockoutSeconds = RATE_LIMIT.LOCKOUT_MINUTES * 60;

	const attempt = await reserveAttempt(db, profileId);
	if (attempt === null) {
		const until = profile.lockout_until ? parseUtc(profile.lockout_until) : 0;
		const remaining = Math.ceil((until - Date.now()) / 1000);
		return { error: lockedResponse(remaining > 0 ? remaining : lockoutSeconds) };
	}

	const { valid, legacy } = await verifyPasswordHash(profile.password_hash, passwordHash);
	if (valid) {
		await resetFailedAttempts(db, profileId);
		return { error: null, legacy };
	}

	const remaining = Math.max(0, RATE_LIMIT.MAX_ATTEMPTS - attempt);
	if (remaining === 0) {
		await db
			.prepare('UPDATE profiles SET lockout_until = ? WHERE id = ?')
			.bind(new Date(Date.now() + lockoutSeconds * 1000).toISOString(), profileId)
			.run();
	}
	return {
		error: json(
			{
				error: 'Invalid password',
				attempts_remaining: remaining,
				...(remaining === 0 && { retry_after_seconds: lockoutSeconds })
			},
			401
		)
	};
}

/**
 * Upgrade a legacy v1 hash to v2 server-side hash
 */
export async function upgradePasswordHash(
	db: D1Database,
	profileId: string,
	transportHash: string
): Promise<void> {
	const newHash = await hashPasswordServer(transportHash);
	const clientSalt = extractClientSalt(transportHash);
	await db
		.prepare('UPDATE profiles SET password_hash = ?, password_salt = ? WHERE id = ?')
		.bind(newHash, clientSalt, profileId)
		.run();
}

/**
 * Reset failed attempts after successful authentication
 */
export async function resetFailedAttempts(db: D1Database, profileId: string): Promise<void> {
	await db
		.prepare(
			`
		UPDATE profiles
		SET failed_attempts = 0, lockout_until = NULL
		WHERE id = ?
	`
		)
		.bind(profileId)
		.run();
}

/**
 * Fetch a profile by ID, returning a 404 Response if not found
 */
export async function getProfileOrError(
	db: D1Database,
	profileId: string
): Promise<{ profile: ProfileRow; error?: undefined } | { profile?: undefined; error: Response }> {
	const profile = await db
		.prepare('SELECT * FROM profiles WHERE id = ?')
		.bind(profileId)
		.first<ProfileRow>();

	if (!profile) {
		return {
			error: new Response(JSON.stringify({ error: 'Profile not found' }), {
				status: 404,
				headers: { 'Content-Type': 'application/json' }
			})
		};
	}

	return { profile };
}

/** Verify password and, unless told otherwise, upgrade a legacy hash. */
export async function verifyAndUpgrade(
	db: D1Database,
	profile: ProfileRow,
	profileId: string,
	passwordHash: string,
	options?: { upgrade?: boolean }
): Promise<{ error: Response } | { error: null; legacy: boolean }> {
	const { upgrade = true } = options ?? {};

	const auth = await verifyPassword(db, profile, profileId, passwordHash);
	if (auth.error) return { error: auth.error };

	if (upgrade && auth.legacy) {
		await upgradePasswordHash(db, profileId, passwordHash);
	}

	return { error: null, legacy: auth.legacy };
}

/**
 * Hash a transport hash server-side and extract the client salt in one call
 */
export async function hashPasswordWithSalt(
	transportHash: string
): Promise<{ hash: string; clientSalt: string | null }> {
	const hash = await hashPasswordServer(transportHash);
	const clientSalt = extractClientSalt(transportHash);
	return { hash, clientSalt };
}

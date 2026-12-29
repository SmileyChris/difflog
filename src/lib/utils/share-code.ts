/**
 * Temporary share code utilities for profile import
 * Codes are short-lived (2 min), single-use, human-readable
 */

/** Letters and digits that aren't easily confused with each other */
export const SHARE_CODE_CHARSET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const SHARE_CODE_LENGTH = 8;

const CODE_PATTERN = new RegExp(`^[${SHARE_CODE_CHARSET}]{${SHARE_CODE_LENGTH}}$`);

/** Extract the code from input like `diff-abcd-efgh`: no prefix, no dashes, upper case */
export function parseShareCode(input: string): string {
	return input.trim().toUpperCase().replace(/^DIFF-/, '').replace(/[-\s]/g, '');
}

/** Check if input looks like a share code (with or without diff- prefix) */
export function isShareCode(input: string): boolean {
	return CODE_PATTERN.test(parseShareCode(input));
}

/** Format a code for display: diff-xxxx-xxxx */
export function formatShareCode(code: string): string {
	return `diff-${code.toLowerCase().replace(/^(.{4})/, '$1-')}`;
}

/**
 * The profile ID in `input`, or null if it isn't one. IDs are UUIDs, without the
 * dashes when an older CLI made the profile.
 */
export function parseProfileId(input: string): string | null {
	const id = input.trim().toLowerCase();
	return /^[0-9a-f]{8}(-?)[0-9a-f]{4}\1[0-9a-f]{4}\1[0-9a-f]{4}\1[0-9a-f]{12}$/.test(id) ? id : null;
}

/** Check if a share code is still alive (not consumed or expired) */
export async function peekShareCode(code: string): Promise<boolean> {
	const normalized = parseShareCode(code);
	const res = await fetch(`/api/share-code/${normalized}`, { method: 'HEAD' });
	return res.ok;
}

/** POST to create a temporary share code for a profile ID */
export async function createShareCode(profileId: string): Promise<{ code: string }> {
	const res = await fetch('/api/share-code', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ profile_id: profileId })
	});
	if (!res.ok) {
		const data = await res.json().catch(() => ({}));
		throw new Error((data as { error?: string }).error || 'Failed to create share code');
	}
	return res.json();
}

/** GET to resolve a share code to a profile ID (consumes the code) */
export async function resolveShareCode(code: string): Promise<string> {
	const normalized = parseShareCode(code);
	const res = await fetch(`/api/share-code/${normalized}`);
	if (!res.ok) {
		const data = await res.json().catch(() => ({}));
		throw new Error((data as { error?: string }).error || 'Invalid or expired share code');
	}
	const data: { profile_id: string } = await res.json();
	return data.profile_id;
}

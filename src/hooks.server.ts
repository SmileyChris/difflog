import type { Handle } from '@sveltejs/kit';

/**
 * Security headers for pages and API responses. The content security policy is
 * in svelte.config.js, and static files get theirs from `_headers`.
 */
const HEADERS: Record<string, string> = {
	'X-Content-Type-Options': 'nosniff',
	'X-Frame-Options': 'DENY',
	'Referrer-Policy': 'strict-origin-when-cross-origin',
	// The camera scans QR codes when importing a profile
	'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()'
};

export const handle: Handle = async ({ event, resolve }) => {
	const response = await resolve(event);
	for (const [name, value] of Object.entries(HEADERS)) response.headers.set(name, value);
	return response;
};

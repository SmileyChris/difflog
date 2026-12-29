import { fetchJson as sharedFetchJson } from '../lib/utils/api';

export { ApiError } from '../lib/utils/api';

export const BASE = process.env.DIFFLOG_URL || 'https://difflog.dev';

/** Fetch with localhost IPv6 fallback (Bun resolves localhost to ::1 on some Linux systems) */
export async function localAwareFetch(url: string, init?: RequestInit): Promise<Response> {
	try {
		return await fetch(url, init);
	} catch {
		const ipv6 = url.replace(/\/\/localhost([:\/])/, '//[::1]$1');
		if (ipv6 !== url) return fetch(ipv6, init);
		throw new Error(`Unable to connect to ${url}`);
	}
}

/** CLI-specific fetchJson that uses localAwareFetch */
export function cliFetchJson<T>(url: string, init?: RequestInit): Promise<T> {
	return sharedFetchJson<T>(url, init, localAwareFetch);
}

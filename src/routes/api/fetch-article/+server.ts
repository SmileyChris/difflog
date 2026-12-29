/**
 * GET /api/fetch-article?url=...
 * Server-side article text extraction. Fetches the URL from Cloudflare,
 * strips HTML tags, and returns plain text. Used as fallback when Jina Reader
 * can't access the content.
 */

import type { RequestHandler } from './$types';
import { isAllowedUrl, json, readCapped } from '../http';

const MAX_CONTENT_LENGTH = 5000;
const MAX_PAGE_BYTES = 2_000_000;
const MAX_REDIRECTS = 5;
const FETCH_TIMEOUT = 10000;

function stripHtml(html: string): string {
	return html
		.replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
		.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
		.replace(/<nav[^>]*>[\s\S]*?<\/nav>/gi, '')
		.replace(/<header[^>]*>[\s\S]*?<\/header>/gi, '')
		.replace(/<footer[^>]*>[\s\S]*?<\/footer>/gi, '')
		.replace(/<[^>]+>/g, ' ')
		.replace(/&nbsp;/g, ' ')
		.replace(/&amp;/g, '&')
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/\s+/g, ' ')
		.trim();
}

/** Follow redirects by hand, so that each hop is checked. */
async function fetchPage(url: URL, signal: AbortSignal): Promise<Response | null> {
	for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
		if (!isAllowedUrl(url)) return null;
		const res = await fetch(url.href, {
			signal,
			redirect: 'manual',
			headers: {
				'User-Agent': 'Mozilla/5.0 (compatible; difflog/1.0)',
				'Accept': 'text/html,application/xhtml+xml,text/plain'
			}
		});
		const location = res.headers.get('location');
		if (res.status < 300 || res.status >= 400 || !location) return res;
		await res.body?.cancel();
		url = new URL(location, url);
	}
	return null;
}

export const GET: RequestHandler = async ({ url, request }) => {
	// Browsers say where a request comes from; other sites' pages don't get to use this
	const site = request.headers.get('sec-fetch-site');
	if (site && site !== 'same-origin') return json({ error: 'Not allowed' }, 403);

	const target = url.searchParams.get('url');
	if (!target) return json({ error: 'Missing url parameter' }, 400);
	if (!URL.canParse(target)) return json({ error: 'Invalid URL' }, 400);

	try {
		// One deadline for the whole thing, including reading the body
		const res = await fetchPage(new URL(target), AbortSignal.timeout(FETCH_TIMEOUT));
		if (!res) return json({ error: 'URL not allowed' }, 400);
		if (!res.ok) return json({ error: `Upstream returned ${res.status}` }, 502);

		const contentType = res.headers.get('content-type') || '';
		if (contentType && !/^(text\/|application\/(xhtml\+xml|xml|json))/i.test(contentType)) {
			return json({ error: 'Not a text page' }, 502);
		}
		const { text: raw } = await readCapped(res.body as ReadableStream<Uint8Array> | null, MAX_PAGE_BYTES);
		const text = /html/i.test(contentType) ? stripHtml(raw) : raw;
		return json({ text: text.slice(0, MAX_CONTENT_LENGTH) });
	} catch (e) {
		console.error('Article fetch failed:', e);
		return json({ error: 'Fetch failed' }, 502);
	}
};

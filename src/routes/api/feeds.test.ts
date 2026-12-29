import { afterEach, expect, spyOn, test } from 'bun:test';
import { POST } from './feeds/+server';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const seconds = (days: number) => Math.floor(Date.now() / 1000 - days * 86_400);

/** Answer by host, and record what was asked for. */
function mockSites(sites: Record<string, (url: URL) => unknown>): URL[] {
	spyOn(console, 'warn').mockImplementation(() => {});
	const urls: URL[] = [];
	globalThis.fetch = (async (input: string) => {
		const url = new URL(input);
		urls.push(url);
		const answer = sites[url.host]?.(url);
		if (answer === undefined) return new Response('', { status: 429 });
		return typeof answer === 'string' ? new Response(answer) : Response.json(answer);
	}) as unknown as typeof fetch;
	return urls;
}

async function getFeeds(body: unknown) {
	const response = await POST({ request: new Request('http://x/api/feeds', { method: 'POST', body: JSON.stringify(body) }) } as any);
	return { status: response.status, ...(await response.json() as any) };
}

test('only what falls in the window is returned, and each link once', async () => {
	const urls = mockSites({
		'hn.algolia.com': () => ({ hits: [
			{ title: 'New', url: 'https://a', points: 90, created_at_i: seconds(1), objectID: '1' },
			{ title: 'Ask HN', points: 40, created_at_i: seconds(1), objectID: '2' },
		] }),
		'lobste.rs': () => [
			{ title: 'Same link', url: 'https://a', short_id: 'x', created_at: ago(1) },
			{ title: 'Too old', url: 'https://b', short_id: 'y', created_at: ago(5) },
		],
	});
	const { feeds } = await getFeeds({ languages: ['Rust'], windowDays: 2 });
	expect(feeds.hn.map((i: any) => i.url)).toEqual(['https://a', 'https://news.ycombinator.com/item?id=2']);
	expect(feeds.lobsters).toEqual([]);
	expect(feeds.devto).toEqual([]); // the site refused us; the others still count
	expect(urls.some((u) => u.host.includes('reddit'))).toBe(false);
	expect(urls.length).toBeLessThan(45);
});

test('new versions come from endoflife.date and GitHub, without snapshots', async () => {
	mockSites({
		'endoflife.date': () => ({ result: { releases: [
			{ latest: { name: '6.1', date: ago(1).slice(0, 10), link: 'https://django/6.1' } },
			{ latest: { name: '5.2', date: '2020-01-01' } },
		] } }),
		'github.com': () => `<feed><title>x</title>
			<entry><title>0.9 &amp; more</title><link rel="alternate" href="https://gh/0.9"/><updated>${ago(1)}</updated></entry>
			<entry><title>0.10-alpha1</title><link href="https://gh/a"/><updated>${ago(1)}</updated></entry></feed>`,
	});
	const { feeds } = await getFeeds({ frameworks: ['Django', 'FastAPI'] });
	expect(feeds.releases.map((r: any) => [r.title, r.url])).toEqual([
		['Django 6.1', 'https://django/6.1'],
		['FastAPI 0.9 & more', 'https://gh/0.9'],
	]);
});

test('advisories are kept only for the right package in the right ecosystem', async () => {
	const advisory = (ecosystem: string, extra = {}) => ({
		summary: 'Bad thing', severity: 'high', html_url: `https://gh/${ecosystem}`, published_at: ago(1),
		vulnerabilities: [{ package: { ecosystem, name: 'Django' }, first_patched_version: '6.1.4' }], ...extra,
	});
	mockSites({ 'api.github.com': (url) => (url.pathname === '/advisories'
		? [advisory('pip'), advisory('npm'), advisory('pip', { withdrawn_at: ago(0), html_url: 'https://gh/w' })]
		: { items: [] }) });
	const { feeds } = await getFeeds({ frameworks: ['Django'] });
	expect(feeds.advisories).toHaveLength(1);
	expect(feeds.advisories[0].title).toBe('Bad thing (Django, high severity, fixed in 6.1.4)');
});

test('a malformed profile is refused, and repo names cannot redirect the request', async () => {
	const urls = mockSites({});
	expect((await getFeeds({ languages: 'Rust' })).status).toBe(400);
	expect(urls).toEqual([]);
	await getFeeds({ tools: ['X'], resolvedMappings: { X: { githubRepo: '../../evil/path', devtoTags: ['x'], lobstersTags: [] } } });
	expect(urls.some((u) => u.host === 'github.com')).toBe(false);
});

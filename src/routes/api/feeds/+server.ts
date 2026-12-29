/**
 * POST /api/feeds
 * Fetches news sources on the server, since most don't allow cross-origin requests.
 * A source that fails is left out. The rest are still useful.
 */

import type { RequestHandler } from './$types';
import type { FeedItem, Feeds } from '$lib/utils/feeds';
import { getFeedSources, type TrackedItems } from '$lib/utils/sources';
import { LIMITS, RequestError, errorResponse, json, readJson } from '../http';

const FETCH_TIMEOUT = 8000;
const CACHE_SECONDS = 600;
const DAY = 86_400_000;

// Workers allow 50 outgoing requests per call. These keep the total under 45.
const MAX_DEVTO_TAGS = 8;
const MAX_RELEASE_SOURCES = 24;
const MAX_GITHUB_LANGUAGES = 3;

const LEMMY = 'https://programming.dev';
const HEADERS = { 'User-Agent': 'Difflog/1.0', Accept: 'application/json' };

/** Fetch with a timeout, sharing answers between users for a few minutes. */
async function get(url: string): Promise<Response> {
	const res = await fetch(url, {
		headers: HEADERS,
		signal: AbortSignal.timeout(FETCH_TIMEOUT),
		cf: { cacheTtlByStatus: { '200-299': CACHE_SECONDS, '300-599': 0 }, cacheEverything: true }
	} as RequestInit);
	if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
	return res;
}

const getJson = async <T>(url: string): Promise<T> => (await get(url)).json() as Promise<T>;

/** Run every fetch and join the lists that arrived. */
async function collect(fetches: Promise<FeedItem[]>[]): Promise<FeedItem[]> {
	const results = await Promise.allSettled(fetches);
	return results.flatMap((r) => {
		if (r.status === 'fulfilled') return r.value;
		console.warn('Feed failed:', r.reason instanceof Error ? r.reason.message : r.reason);
		return [];
	});
}

/** Round down so that users share cached answers. */
const cacheable = (time: number) => Math.floor(time / (CACHE_SECONDS * 1000)) * CACHE_SECONDS;
const isoDay = (time: number) => new Date(time).toISOString().slice(0, 10);

/** The highest-voted stories of the whole window, not just of this minute's front page. */
async function fetchHackerNews(since: number): Promise<FeedItem[]> {
	const filters = encodeURIComponent(`created_at_i>${cacheable(since)},points>30`);
	const { hits } = await getJson<{
		hits: { title?: string; url?: string; points?: number; created_at_i: number; objectID: string }[];
	}>(`https://hn.algolia.com/api/v1/search?tags=story&numericFilters=${filters}&hitsPerPage=50`);

	return hits.filter((hit) => hit.title).map((hit) => {
		const discussionUrl = `https://news.ycombinator.com/item?id=${hit.objectID}`;
		return {
			title: hit.title!,
			url: hit.url || discussionUrl,
			discussionUrl: hit.url ? discussionUrl : undefined,
			score: hit.points,
			source: 'HN',
			date: hit.created_at_i * 1000
		};
	});
}

async function fetchLobsters(path: string): Promise<FeedItem[]> {
	const stories = await getJson<{
		title?: string; url?: string; comments_url?: string; short_id: string; score?: number; created_at?: string;
	}[]>(`https://lobste.rs/${path}.json`);

	return stories.filter((story) => story.title).map((story) => {
		const discussionUrl = story.comments_url || `https://lobste.rs/s/${story.short_id}`;
		return {
			title: story.title!,
			url: story.url || discussionUrl,
			discussionUrl: story.url ? discussionUrl : undefined,
			score: story.score,
			source: 'Lobsters',
			date: story.created_at ? Date.parse(story.created_at) : undefined
		};
	});
}

/** Popular links from a Lemmy community, read through one server that follows them all. */
async function fetchLemmy(community: string, windowDays: number): Promise<FeedItem[]> {
	const { posts } = await getJson<{
		posts: {
			post: { id: number; name: string; url?: string; url_content_type?: string; published: string; nsfw?: boolean };
			counts: { score: number };
		}[];
	}>(`${LEMMY}/api/v3/post/list?community_name=${community}&sort=${windowDays > 1 ? 'TopWeek' : 'TopDay'}&limit=50`);

	// Posts without a link are mostly questions, and pictures mostly jokes
	return posts.filter(({ post, counts }) =>
		post.url && !post.nsfw && counts.score >= 20 &&
		!/^(image|video)\//.test(post.url_content_type ?? '') && !/\/pictrs\/|\/image_proxy/.test(post.url)
	).map(({ post, counts }) => ({
		title: post.name,
		url: post.url!,
		discussionUrl: `${LEMMY}/post/${post.id}`,
		score: counts.score,
		source: 'Lemmy',
		date: Date.parse(post.published)
	}));
}

/** New repositories, by stars */
async function fetchGitHubRepos(language: string, since: number, count: number): Promise<FeedItem[]> {
	const query = `created:>${isoDay(since)}${language ? ` language:"${language.toLowerCase()}"` : ''}`;
	const { items } = await getJson<{
		items?: { full_name: string; description?: string; html_url: string; stargazers_count: number; created_at: string }[];
	}>(`https://api.github.com/search/repositories?q=${encodeURIComponent(query)}&sort=stars&order=desc&per_page=${count}`);

	return (items ?? []).map((repo) => ({
		title: `${repo.full_name}: ${repo.description || 'No description'}`,
		url: repo.html_url,
		score: repo.stargazers_count,
		source: `GitHub${language ? ` (${language})` : ''}`,
		date: Date.parse(repo.created_at)
	}));
}

async function fetchDevTo(tags: string[], windowDays: number): Promise<FeedItem[]> {
	const perTag = Math.max(2, Math.floor(12 / tags.length));
	const items: FeedItem[] = [];
	// Two at a time with a pause: Dev.to answers bursts with 429
	for (let i = 0; i < tags.length; i += 2) {
		if (i > 0) await new Promise((resolve) => setTimeout(resolve, 400));
		items.push(...await collect(tags.slice(i, i + 2).map(async (tag) => {
			const articles = await getJson<{
				title?: string; url: string; positive_reactions_count?: number; published_at?: string;
			}[]>(`https://dev.to/api/articles?tag=${encodeURIComponent(tag)}&top=${windowDays}&per_page=${perTag}`);
			return articles.filter((article) => article.title).map((article) => ({
				title: article.title!,
				url: article.url,
				score: article.positive_reactions_count,
				source: 'Dev.to',
				date: article.published_at ? Date.parse(article.published_at) : undefined
			}));
		})));
	}
	return items;
}

const REPO = /^[\w.-]+\/[\w.-]+$/;
// Words, and short forms such as 3.16.0a3, go1.28rc1 and 16.0.0-next.2
const PRERELEASE = /snapshot|nightly|canary|insiders|preview|alpha|beta|\bdev|\brc\b|-next\b|\d[-._ ]?(a|b|rc)[-.]?\d/i;

const unescapeXml = (text: string) =>
	text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

/** Versions of one project, from its GitHub releases feed (no API rate limit) or endoflife.date */
async function fetchReleases(name: string, from: string, since: number): Promise<FeedItem[]> {
	if (REPO.test(from)) {
		const feed = await (await get(`https://github.com/${from}/releases.atom`)).text();
		return feed.split('<entry>').slice(1).flatMap((entry) => {
			const title = unescapeXml(entry.match(/<title>([^<]*)<\/title>/)?.[1] ?? '');
			const url = unescapeXml(entry.match(/<link[^>]*href="([^"]+)"/)?.[1] ?? '');
			const date = Date.parse(entry.match(/<updated>([^<]+)<\/updated>/)?.[1] ?? '');
			if (!title || !url || !(date >= since) || PRERELEASE.test(title)) return [];
			return [{ title: title.toLowerCase().includes(name.toLowerCase()) ? title : `${name} ${title}`, url, source: 'Release', date }];
		}).slice(0, 4);
	}

	const { result } = await getJson<{
		result: { releases?: { latest?: { name: string; date?: string; link?: string } }[]; links?: { html?: string } };
	}>(`https://endoflife.date/api/v1/products/${encodeURIComponent(from)}`);
	return (result.releases ?? []).flatMap(({ latest }) => {
		// Dates without a time: count the whole day
		if (!latest?.date || Date.parse(latest.date) < since - DAY) return [];
		return [{
			title: `${name} ${latest.name}`,
			url: latest.link || result.links?.html || `https://endoflife.date/${from}`,
			source: 'Release',
			date: Date.parse(latest.date)
		}];
	}).slice(0, 4);
}

/** Published security advisories for the packages a profile uses */
async function fetchAdvisories(packages: string[], since: number): Promise<FeedItem[]> {
	const names = [...new Set(packages.map((p) => p.slice(p.indexOf(':') + 1)))];
	const advisories = await getJson<{
		summary: string; severity: string; html_url: string; published_at: string; withdrawn_at?: string | null;
		vulnerabilities?: { package?: { ecosystem: string; name: string }; first_patched_version?: string | null }[];
	}[]>(
		`https://api.github.com/advisories?affects=${encodeURIComponent(names.join(','))}` +
		`&published=${encodeURIComponent(`>=${isoDay(since)}`)}&per_page=30`
	);

	return advisories.flatMap((advisory) => {
		const affected = (advisory.vulnerabilities ?? []).filter(({ package: p }) =>
			p && packages.includes(`${p.ecosystem}:${p.name.toLowerCase()}`)
		);
		if (advisory.withdrawn_at || affected.length === 0) return [];
		const fixes = [...new Set(affected.map((v) => v.first_patched_version).filter(Boolean))];
		return [{
			title: `${advisory.summary} (${affected[0].package!.name}, ${advisory.severity} severity${fixes.length ? `, fixed in ${fixes.join(', ')}` : ''})`,
			url: advisory.html_url,
			source: 'Security advisory',
			date: Date.parse(advisory.published_at)
		}];
	}).slice(0, 10);
}

/** Profile fields as short lists of strings, whatever was sent */
function readProfile(body: Record<string, unknown>): TrackedItems {
	const strings = (value: unknown): string[] => {
		if (value === undefined || value === null) return [];
		if (!Array.isArray(value)) throw new RequestError('Invalid profile');
		return value.filter((v): v is string => typeof v === 'string' && v.length <= 100).slice(0, 50);
	};
	const mappings: TrackedItems['resolvedMappings'] = {};
	for (const [item, mapping] of Object.entries((body.resolvedMappings as Record<string, any>) ?? {}).slice(0, 200)) {
		mappings[item] = {
			lobstersTags: strings(mapping?.lobstersTags),
			devtoTags: strings(mapping?.devtoTags),
			githubRepo: REPO.test(mapping?.githubRepo) ? mapping.githubRepo : undefined
		};
	}
	return {
		languages: strings(body.languages),
		frameworks: strings(body.frameworks),
		tools: strings(body.tools),
		topics: strings(body.topics),
		resolvedMappings: mappings
	};
}

export const POST: RequestHandler = async ({ request }) => {
	try {
		const body = await readJson<Record<string, unknown>>(request, LIMITS.PROFILE_BODY);
		const profile = readProfile(body);
		const sources = getFeedSources(profile);

		// Clients that don't send a window get the longest one
		const windowDays = Math.min(Math.max(Math.ceil(Number(body.windowDays) || 7), 1), 7);
		const since = Date.now() - windowDays * DAY;

		const languages = profile.languages!.length > 0 ? profile.languages!.slice(0, MAX_GITHUB_LANGUAGES) : [''];
		const perLanguage = Math.max(3, Math.floor(10 / languages.length));
		const devtoTags = sources.devtoTags.length > 0 ? sources.devtoTags.slice(0, MAX_DEVTO_TAGS) : ['programming'];
		// Known tags only, so nothing to escape. Lobsters answers 404 to `rust,c%2B%2B`.
		const lobstersPaths = ['hottest', ...(sources.lobstersTags.length > 0 ? [`t/${sources.lobstersTags.join(',')}`] : [])];

		const [hn, lobsters, lemmy, github, devto, releases, advisories] = await Promise.all([
			collect([fetchHackerNews(since)]),
			collect(lobstersPaths.map(fetchLobsters)),
			collect(sources.lemmyCommunities.map((community) => fetchLemmy(community, windowDays))),
			collect(languages.map((language) => fetchGitHubRepos(language, since, perLanguage))),
			fetchDevTo(devtoTags, windowDays),
			collect(sources.releases.slice(0, MAX_RELEASE_SOURCES).map((r) => fetchReleases(r.name, r.from, since))),
			sources.packages.length > 0 ? collect([fetchAdvisories(sources.packages, since)]) : []
		]);

		// Keep what's in the window, once: a story is often on several tags or sites
		const seen = new Set<string>();
		const fresh = (items: FeedItem[], earliest = since) => items.filter((item) => {
			if ((item.date && item.date < earliest) || seen.has(item.url)) return false;
			seen.add(item.url);
			return true;
		});
		const feeds: Feeds = {
			releases: fresh(releases, since - DAY),
			advisories: fresh(advisories, since - DAY),
			hn: fresh(hn),
			lobsters: fresh(lobsters).slice(0, 30),
			lemmy: fresh(lemmy).slice(0, 30),
			github: fresh(github, since - DAY),
			devto: fresh(devto)
		};
		return json({ feeds });
	} catch (error) {
		return errorResponse(error, 'Feeds error');
	}
};

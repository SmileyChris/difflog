/**
 * Core diff generation logic extracted from +page.svelte.
 * Handles the orchestration of feed fetching, AI synthesis, and content processing.
 */
import type { Diff } from '$lib/stores/history.svelte';
import { buildPrompt, type DiffPrompt } from '$lib/utils/prompt';
import type { ResolvedMapping, ApiKeys, ProviderSelections, ModelSelections } from '$lib/utils/sync';
import { getUnmappedItems, resolveSourcesForItem, curateGeneralFeeds, formatItemsForPrompt, formatWebSearchForPrompt, type FeedItem, type Feeds } from '$lib/utils/feeds';
import { searchWeb } from '$lib/utils/search';
import { synthesizeDiff } from '$lib/utils/llm';
import { normalizeStories } from '$lib/utils/stories';
import { resolveModel } from '$lib/utils/providers';
import { DEPTH_TOKEN_LIMITS, type GenerationDepth } from '$lib/utils/constants';

export interface GenerateOptions {
	profile: {
		name: string;
		languages: string[];
		frameworks: string[];
		tools: string[];
		topics: string[];
		depth: GenerationDepth;
		resolvedMappings?: Record<string, ResolvedMapping>;
		customFocus?: string;
		/** A step set to `null` was turned off by the user; a missing step was never configured. */
		providerSelections?: ProviderSelections;
		modelSelections?: ModelSelections;
		apiKeys?: Partial<ApiKeys>;
	};
	selectedDepth: GenerationDepth;
	lastDiffDate: string | null;
	lastDiffContent?: string;
	onMappingsResolved?: (mappings: Record<string, unknown>) => void;
	apiHost?: string; // Optional: API host (e.g., 'https://difflog.dev'), defaults to relative paths for web
}

export interface GenerateResult {
	diff: Diff;
}

// Stage cache for resume-from-failure
let _stageCache: {
	timestamp: number;
	profileHash: string;
	/** Spent on search and curation */
	gatheringCost: number;
	prompt: DiffPrompt;
} | null = null;

const FEEDS_TIMEOUT = 45_000;
const CACHE_TTL = 15 * 60 * 1000; // 15 minutes

function computeProfileHash(options: GenerateOptions): string {
	const { profile, selectedDepth } = options;
	// Not the synthesis provider: switching it is a good reason to resume
	return JSON.stringify({
		name: profile.name,
		customFocus: profile.customFocus,
		search: profile.providerSelections?.search,
		curation: profile.providerSelections?.curation,
		lastDiffDate: options.lastDiffDate,
		languages: profile.languages,
		frameworks: profile.frameworks,
		tools: profile.tools,
		topics: profile.topics,
		depth: selectedDepth
	});
}

function isCacheValid(options: GenerateOptions): boolean {
	if (!_stageCache) return false;
	if (Date.now() - _stageCache.timestamp > CACHE_TTL) return false;
	return _stageCache.profileHash === computeProfileHash(options);
}

export function hasStageCache(): boolean {
	return _stageCache !== null;
}

export function clearStageCache(): void {
	_stageCache = null;
}

/**
 * Calculate the time window in days based on last diff date.
 */
function calculateWindowDays(lastDiffDate: string | null): number {
	if (!lastDiffDate) return 7;
	const daysSince = Math.ceil((Date.now() - new Date(lastDiffDate).getTime()) / 86400000);
	return Math.min(Math.max(daysSince, 1), 7);
}

/**
 * Clean the raw diff content by removing preamble and normalizing entities.
 */
function cleanDiffContent(rawContent: string): string {
	let content = rawContent;

	// Strip any echoed date/Intelligence Window line the model may have produced
	const dateStart = content.indexOf('Intelligence Window');
	if (dateStart >= 0) {
		// Find the line start
		let lineStart = content.lastIndexOf('\n', dateStart);
		lineStart = lineStart >= 0 ? lineStart + 1 : 0;
		// Find the end of the date block (skip trailing --- separator)
		let lineEnd = content.indexOf('\n', dateStart);
		if (lineEnd < 0) lineEnd = content.length;
		// Check for --- separator after the date line
		const afterDate = content.slice(lineEnd).replace(/^\n+/, '');
		if (afterDate.startsWith('---')) {
			lineEnd = lineEnd + content.slice(lineEnd).indexOf('---') + 3;
		}
		content = content.slice(0, lineStart) + content.slice(lineEnd).replace(/^\n+/, '');
	}

	// Decode HTML entities that some models (e.g. Gemini) emit instead of plain Unicode
	content = content
		.replace(/&middot;/g, '·')
		.replace(/&mdash;/g, '—')
		.replace(/&ndash;/g, '–')
		.replace(/&rarr;/g, '→')
		.replace(/&larr;/g, '←')
		.replace(/&bull;/g, '•')
		.replace(/&hellip;/g, '…')
		.replace(/&amp;/g, '&');

	return normalizeStories(content.trim());
}

/** Run `fn` over all items with at most `limit` in flight. */
async function runLimited<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
	const queue = [...items];
	await Promise.all(
		Array.from({ length: Math.min(limit, queue.length) }, async () => {
			for (let item = queue.shift(); item !== undefined; item = queue.shift()) await fn(item);
		})
	);
}

/**
 * Generate a new diff based on the user's profile and preferences.
 * This orchestrates the entire generation pipeline.
 */
export async function generateDiffContent(options: GenerateOptions): Promise<GenerateResult> {
	const { profile, selectedDepth, lastDiffDate, lastDiffContent, onMappingsResolved } = options;
	const startTime = Date.now();

	const keys: ApiKeys = {
		anthropic: profile.apiKeys?.anthropic,
		serper: profile.apiKeys?.serper,
		perplexity: profile.apiKeys?.perplexity,
		openai: profile.apiKeys?.openai,
		deepseek: profile.apiKeys?.deepseek,
		gemini: profile.apiKeys?.gemini
	};

	const synthesisProvider = profile.providerSelections?.synthesis || 'anthropic';
	let gatheringCost = 0;
	const onCost = (usd: number) => { gatheringCost += usd; };

	let prompt: DiffPrompt;
	const canResume = isCacheValid(options) && _stageCache?.prompt;

	if (canResume && _stageCache) {
		// Resume from cache — skip feed/search/prompt stages
		prompt = _stageCache.prompt;
		gatheringCost = _stageCache.gatheringCost;
	} else {
		// Clear stale cache and run full pipeline
		_stageCache = null;

		const curationProvider = profile.providerSelections?.curation;
		const curationModel = resolveModel(curationProvider, 'curation', profile.modelSelections);

		// Resolve unmapped custom items
		let currentProfile = profile;
		const unmapped = getUnmappedItems(profile);
		if (unmapped.length > 0) {
			console.log(`Resolving ${unmapped.length} custom item(s):`, unmapped.map((u) => u.item));
			const newMappings = { ...profile.resolvedMappings };
			await runLimited(unmapped, 4, async ({ item, category }) => {
				const mapping = await resolveSourcesForItem(keys, item, category, curationProvider, curationModel, onCost);
				// Leave failures unmapped so the next diff tries again
				if (mapping) newMappings[item] = mapping;
			});
			onMappingsResolved?.(newMappings);
			currentProfile = { ...profile, resolvedMappings: newMappings };
		}

		const windowDays = calculateWindowDays(lastDiffDate);

		// Search the web while fetching feeds and picking the relevant stories from them
		const [webSearchResults, feedItems] = await Promise.all([
			searchWeb(keys, currentProfile, profile.providerSelections?.search, { windowDays, onCost }).catch(() => []),
			fetchFeedItems()
		]);

		async function fetchFeedItems(): Promise<FeedItem[]> {
			try {
				const res = await fetch(`${options.apiHost ?? ''}/api/feeds`, {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						languages: currentProfile.languages || [],
						frameworks: currentProfile.frameworks || [],
						tools: currentProfile.tools || [],
						topics: currentProfile.topics || [],
						resolvedMappings: currentProfile.resolvedMappings || {},
						windowDays
					}),
					signal: AbortSignal.timeout(FEEDS_TIMEOUT)
				});
				if (!res.ok) return [];
				const { feeds = {} } = (await res.json()) as { feeds?: Feeds };
				const general = [...(feeds.hn || []), ...(feeds.lobsters || []), ...(feeds.lemmy || [])];
				return [
					...(await curateGeneralFeeds(keys, general, currentProfile, curationProvider, curationModel, onCost)),
					...(feeds.devto || []),
					...(feeds.releases || []),
					...(feeds.advisories || []),
					...(feeds.github || [])
				];
			} catch (e) {
				console.warn('Fetching feeds failed:', e);
				return [];
			}
		}

		// Without sources a model makes up news. Perplexity does its own searching.
		if (feedItems.length === 0 && webSearchResults.length === 0 && synthesisProvider !== 'perplexity') {
			throw new Error('No news sources could be reached. Check your connection and try again.');
		}

		const feedContext = formatItemsForPrompt(feedItems);
		const webContext = formatWebSearchForPrompt(webSearchResults);

		// Build prompt
		prompt = buildPrompt(
			{ ...currentProfile, depth: selectedDepth },
			feedContext,
			lastDiffDate ?? undefined,
			lastDiffContent,
			webContext
		);

		// Cache intermediate results before synthesis
		_stageCache = {
			timestamp: Date.now(),
			profileHash: computeProfileHash(options),
			gatheringCost,
			prompt
		};
	}

	const synthesisModel = resolveModel(synthesisProvider, 'synthesis', profile.modelSelections);
	const maxTokens = DEPTH_TOKEN_LIMITS[selectedDepth] || 8192;

	const { title, content: rawContent, cost } = await synthesizeDiff(
		keys,
		synthesisProvider,
		prompt,
		maxTokens,
		synthesisModel
	);

	// Clear cache on successful synthesis
	_stageCache = null;

	const cleanedContent = cleanDiffContent(rawContent);

	const entry: Diff = {
		id: crypto.randomUUID(),
		title: title || '',
		content: cleanedContent,
		generated_at: new Date().toISOString(),
		duration_seconds: Math.round((Date.now() - startTime) / 1000),
		cost: cost === undefined ? undefined : cost + gatheringCost,
		window_days: calculateWindowDays(lastDiffDate)
	};

	return { diff: entry };
}

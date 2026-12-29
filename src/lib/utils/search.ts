// Web search providers

import { getDefaultModel } from './providers';
import { callOpenAI, openAIContent, openAIText, type OpenAIResponse } from './openai';
import { ANTHROPIC_FALLBACK_BETA } from './anthropic';
import { calculateLLMCost, calculateSearchCost } from './pricing';
import { interleave } from './sources';

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
  /** YYYY-MM-DD, when known */
  date?: string;
}

export interface SearchOptions {
  windowDays?: number;
  onCost?: (usd: number) => void;
}

/** Plain search APIs answer in a second or two. Model-driven ones run several searches. */
const SEARCH_TIMEOUT = 30_000;
const AGENT_SEARCH_TIMEOUT = 90_000;
const MAX_QUERIES = 5;

const DAY = 86_400_000;
const isoDay = (time: number) => new Date(time).toISOString().slice(0, 10);

/** Turn "3 hours ago", "2 weeks ago", "Dec 27, 2026" or "2026-12-27" into YYYY-MM-DD. */
export function parseResultDate(text: string | undefined, now = Date.now()): string | undefined {
  if (!text) return undefined;
  const ago = text.match(/^(\d+)\s*(min|hour|day|week|month|year)/i);
  if (ago) {
    const units: Record<string, number> = { min: 60_000, hour: 3_600_000, day: DAY, week: 7 * DAY, month: 30 * DAY, year: 365 * DAY };
    return isoDay(now - Number(ago[1]) * units[ago[2].toLowerCase()]);
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);
  // Read other formats as UTC, or the day shifts with the user's timezone
  const time = Date.parse(`${text} UTC`);
  return Number.isNaN(time) ? undefined : isoDay(time);
}

/** Drop repeats, and results known to be older than the window. */
function tidyResults(results: WebSearchResult[], windowDays: number): WebSearchResult[] {
  const earliest = isoDay(Date.now() - (windowDays + 1) * DAY);
  const seen = new Set<string>();
  return results.filter(({ url, date }) => {
    if (seen.has(url) || (date && date < earliest)) return false;
    seen.add(url);
    return true;
  });
}

interface SerperResult {
  title: string;
  link: string;
  snippet: string;
  date?: string;
}

interface SerperResponse {
  organic?: SerperResult[];
  news?: SerperResult[];
}

/**
 * Search using Serper.dev Google News API
 */
export async function searchWithSerper(
  apiKey: string,
  queries: string[],
  { windowDays = 7, onCost }: SearchOptions = {}
): Promise<WebSearchResult[]> {
  // Map window days to Google's tbs parameter
  const tbs = windowDays <= 1 ? 'qdr:d' : windowDays <= 7 ? 'qdr:w' : 'qdr:m';

  const queryResults = await Promise.allSettled(
    queries.slice(0, MAX_QUERIES).map(async (q) => {
      const res = await fetch('https://google.serper.dev/news', {
        method: 'POST',
        headers: {
          'X-API-KEY': apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          q,
          tbs,
          autocorrect: false,
          num: 10,
        }),
        signal: AbortSignal.timeout(SEARCH_TIMEOUT),
      });

      if (!res.ok) {
        console.warn(`Serper news search failed for "${q}": ${res.status}`);
        return [];
      }
      onCost?.(calculateSearchCost('serper'));

      const data: SerperResponse = await res.json();
      return (data.news || []).map((item) => ({
        title: item.title,
        url: item.link,
        snippet: item.snippet ?? '',
        date: parseResultDate(item.date),
      }));
    })
  );

  // Take turns between queries, so the most relevant hits of each come first
  const results = tidyResults(
    interleave(queryResults.map(r => (r.status === 'fulfilled' ? r.value : []))),
    windowDays
  );

  console.log(`Serper news search found ${results.length} results from ${queries.length} queries`);
  return results;
}

interface ProfileForSearch {
  languages?: string[];
  frameworks?: string[];
  tools?: string[];
  topics?: string[];
}

/**
 * Build targeted search queries from a user profile
 */
export function buildSearchQueries(profile: ProfileForSearch): string[] {
  // Take turns between categories: five languages shouldn't push out every framework and topic
  return interleave([
    (profile.languages || []).map(name => `${name} programming language news`),
    (profile.frameworks || []).map(name => `${name} release news`),
    (profile.topics || []).map(name => `${name} developer news`),
    (profile.tools || []).map(name => `${name} release news`),
  ]).slice(0, MAX_QUERIES);
}

/**
 * Prompt for providers whose search tool is driven by a model.
 * Returns null when the profile has nothing to search for.
 */
function buildSearchPrompt(profile: ProfileForSearch, windowDays: number): string | null {
  const technologies = [
    ...(profile.languages || []),
    ...(profile.frameworks || []),
    ...(profile.tools || []),
  ].join(', ');
  const topics = (profile.topics || []).join(', ');

  if (!technologies && !topics) return null;

  return `Today is ${isoDay(Date.now())}. Search for developer news published since ${isoDay(Date.now() - windowDays * DAY)} relevant to:
- Technologies: ${technologies || 'general programming'}
- Topics: ${topics || 'general tech'}

Find releases, announcements, blog posts, and significant developments. Search for specific technologies and topics.

List each finding as a single line in this exact format:
ITEM: "Title" | URL | Publication date as YYYY-MM-DD, or "unknown" | Brief description (1 sentence)

Find 5-10 relevant items. Only include items with real URLs you found. Leave out anything older.`;
}

/** Parse the `ITEM:` lines requested by buildSearchPrompt. */
function parseSearchItems(text: string): WebSearchResult[] {
  const results: WebSearchResult[] = [];
  for (const line of text.split('\n')) {
    const match = line.match(/^ITEM:\s*"(.+?)"\s*\|\s*(https?:\/\/[^\s|]+)\s*\|\s*(?:(\d{4}-\d{2}-\d{2}|unknown)\s*\|\s*)?(.+)$/i);
    if (match) {
      const [, title, url, date, snippet] = match;
      results.push({ title: title.trim(), url, snippet: snippet.trim(), date: parseResultDate(date) });
    }
  }
  return results;
}

/**
 * Search using Anthropic's web_search tool (fallback)
 */
export async function searchWithAnthropic(
  apiKey: string,
  profile: ProfileForSearch,
  { windowDays = 7, onCost }: SearchOptions = {}
): Promise<WebSearchResult[]> {
  const prompt = buildSearchPrompt(profile, windowDays);
  if (!prompt) return [];

  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
        'anthropic-beta': ANTHROPIC_FALLBACK_BETA,
      },
      body: JSON.stringify({
        model: getDefaultModel('anthropic', 'search'),
        max_tokens: 8192, // includes thinking, which can't be turned off
        output_config: { effort: 'low' },
        fallbacks: 'default',
        tools: [{
          type: 'web_search_20250305',
          name: 'web_search',
          max_uses: 5,
        }],
        messages: [{
          role: 'user',
          content: prompt,
        }],
      }),
      signal: AbortSignal.timeout(AGENT_SEARCH_TIMEOUT),
    });

    if (!res.ok) {
      console.warn(`Anthropic web search failed: ${res.status}`);
      return [];
    }

    const result = (await res.json()) as {
      content?: { type: string; text?: string; citations?: any[] }[];
      usage?: { input_tokens: number; output_tokens: number; server_tool_use?: { web_search_requests?: number } };
    };
    if (result.usage) {
      onCost?.(
        calculateLLMCost(getDefaultModel('anthropic', 'search')!, result.usage.input_tokens, result.usage.output_tokens) +
        calculateSearchCost('anthropic', result.usage.server_tool_use?.web_search_requests ?? 0)
      );
    }
    const results: WebSearchResult[] = [];

    for (const block of result.content || []) {
      if (block.type === 'text' && block.text) {
        results.push(...parseSearchItems(block.text));
      }

      // Extract from citations if available
      if (block.type === 'text' && block.citations) {
        for (const citation of block.citations) {
          if (citation.type === 'web_search_result_location' && citation.url) {
            if (!results.some(r => r.url === citation.url)) {
              results.push({
                title: citation.title || 'Untitled',
                url: citation.url,
                snippet: citation.cited_text || '',
              });
            }
          }
        }
      }
    }

    console.log(`Anthropic web search found ${results.length} items`);
    return tidyResults(results, windowDays);
  } catch (e) {
    console.warn('Anthropic web search error:', e);
    return [];
  }
}

/**
 * Search using OpenAI's web_search tool
 */
export async function searchWithOpenAI(
  apiKey: string,
  profile: ProfileForSearch,
  { windowDays = 7, onCost }: SearchOptions = {}
): Promise<WebSearchResult[]> {
  const prompt = buildSearchPrompt(profile, windowDays);
  if (!prompt) return [];

  try {
    const res = await callOpenAI(apiKey, {
      model: getDefaultModel('openai', 'search'),
      input: prompt,
      max_output_tokens: 8192,
      reasoning: { effort: 'low' },
      tools: [{ type: 'web_search' }],
      max_tool_calls: 5,
    }, AGENT_SEARCH_TIMEOUT);

    if (!res.ok) {
      console.warn(`OpenAI web search failed: ${res.status}`);
      return [];
    }

    const data = (await res.json()) as OpenAIResponse;
    if (data.usage) {
      onCost?.(
        calculateLLMCost(getDefaultModel('openai', 'search')!, data.usage.input_tokens, data.usage.output_tokens) +
        calculateSearchCost('openai', data.output?.filter(o => o.type === 'web_search_call').length ?? 0)
      );
    }
    const results = parseSearchItems(openAIText(data));

    // Add cited pages the model didn't list
    for (const { type, url, title } of openAIContent(data).flatMap(part => part.annotations ?? [])) {
      if (type === 'url_citation' && url && !results.some(r => r.url === url)) {
        results.push({ title: title || 'Untitled', url, snippet: '' });
      }
    }

    console.log(`OpenAI web search found ${results.length} items`);
    return tidyResults(results, windowDays);
  } catch (e) {
    console.warn('OpenAI web search error:', e);
    return [];
  }
}

interface ApiKeys {
  openai?: string;
  anthropic?: string;
  serper?: string;
  perplexity?: string;
}

/**
 * Search using Perplexity's Search API (raw ranked results, no LLM)
 */
export async function searchWithPerplexity(
  apiKey: string,
  profile: ProfileForSearch,
  { windowDays = 7, onCost }: SearchOptions = {}
): Promise<WebSearchResult[]> {
  const queries = buildSearchQueries(profile);
  if (queries.length === 0) return [];

  try {
    const [year, month, day] = isoDay(Date.now() - windowDays * DAY).split('-');
    const res = await fetch('https://api.perplexity.ai/search', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        query: queries,
        search_type: 'fast',
        max_results: 20, // combined across all queries
        max_tokens_per_page: 200,
        search_after_date_filter: `${month}/${day}/${year}`,
      }),
      signal: AbortSignal.timeout(SEARCH_TIMEOUT),
    });

    if (!res.ok) {
      console.warn(`Perplexity search failed: ${res.status}`);
      return [];
    }

    onCost?.(calculateSearchCost('perplexity'));
    const data = (await res.json()) as { results?: WebSearchResult[] };
    const results = tidyResults((data.results || []).map(({ title, url, snippet, date }) => ({
      title, url, snippet: (snippet ?? '').replace(/\s+/g, ' ').trim(), date: parseResultDate(date)
    })), windowDays);

    console.log(`Perplexity search found ${results.length} items`);
    return results;
  } catch (e) {
    console.warn('Perplexity search error:', e);
    return [];
  }
}

/**
 * Unified search function.
 * `null` means the user turned search off. A chosen provider is the only one used:
 * searches cost money, so we never bill a different provider than the one picked.
 * With no choice recorded (`undefined`), fall back: Serper (cheapest) > Perplexity > OpenAI > Anthropic (most expensive)
 */
export async function searchWeb(
  keys: ApiKeys,
  profile: ProfileForSearch,
  preferredProvider?: string | null,
  options: SearchOptions = {}
): Promise<WebSearchResult[]> {
  if (preferredProvider === null) return [];

  const order = ['serper', 'perplexity', 'openai', 'anthropic'] as const;
  const provider = preferredProvider ?? order.find(p => keys[p]);
  if (!provider) return [];
  if (!keys[provider as keyof ApiKeys]) {
    console.warn(`Skipping web search: no API key for ${provider}`);
    return [];
  }

  switch (provider) {
    case 'serper': return searchWithSerper(keys.serper!, buildSearchQueries(profile), options);
    case 'perplexity': return searchWithPerplexity(keys.perplexity!, profile, options);
    case 'openai': return searchWithOpenAI(keys.openai!, profile, options);
    case 'anthropic': return searchWithAnthropic(keys.anthropic!, profile, options);
    default: return [];
  }
}

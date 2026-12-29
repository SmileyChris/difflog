// Web search providers - Serper (Google) with fallback to Anthropic's tool

import { getDefaultModel } from './providers';
import { callOpenAI, openAIContent, openAIText, type OpenAIResponse } from './openai';
import { ANTHROPIC_FALLBACK_BETA } from './anthropic';

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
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
  windowDays: number = 7
): Promise<WebSearchResult[]> {
  // Map window days to Google's tbs parameter
  const tbs = windowDays <= 1 ? 'qdr:d' : windowDays <= 7 ? 'qdr:w' : 'qdr:m';

  const results: WebSearchResult[] = [];
  const seen = new Set<string>();

  // Run queries in parallel, limit to 5
  const queryResults = await Promise.allSettled(
    queries.slice(0, 5).map(async (q) => {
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
      });

      if (!res.ok) {
        console.warn(`Serper news search failed for "${q}": ${res.status}`);
        return [];
      }

      const data: SerperResponse = await res.json();
      return (data.news || []).map((item) => ({
        title: item.title,
        url: item.link,
        snippet: item.snippet,
      }));
    })
  );

  for (const result of queryResults) {
    if (result.status === 'fulfilled') {
      for (const item of result.value) {
        if (!seen.has(item.url)) {
          seen.add(item.url);
          results.push(item);
        }
      }
    }
  }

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
  const queries: string[] = [];
  const techs = [
    ...(profile.languages || []),
    ...(profile.frameworks || []),
    ...(profile.tools || []),
  ];

  // Technology-specific queries (limit to top 3)
  for (const tech of techs.slice(0, 3)) {
    queries.push(`${tech} release announcement`);
  }

  // Add a general "news" query for primary tech
  if (techs.length > 0) {
    queries.push(`${techs[0]} news updates`);
  }

  // Topic-specific queries
  for (const topic of (profile.topics || []).slice(0, 2)) {
    queries.push(`${topic} developer news`);
  }

  return queries;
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

  return `Search for recent developer news from the past ${windowDays} days relevant to:
- Technologies: ${technologies || 'general programming'}
- Topics: ${topics || 'general tech'}

Find releases, announcements, blog posts, and significant developments. Search for specific technologies and topics.

List each finding as a single line in this exact format:
ITEM: "Title" | URL | Brief description (1 sentence)

Find 5-10 relevant items. Only include items with real URLs you found.`;
}

/** Parse the `ITEM:` lines requested by buildSearchPrompt. */
function parseSearchItems(text: string): WebSearchResult[] {
  const results: WebSearchResult[] = [];
  for (const line of text.split('\n')) {
    const match = line.match(/^ITEM:\s*"([^"]+)"\s*\|\s*(https?:\/\/[^\s|]+)\s*\|\s*(.+)$/i);
    if (match) {
      results.push({ title: match[1].trim(), url: match[2].trim(), snippet: match[3].trim() });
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
  windowDays: number = 7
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
    });

    if (!res.ok) {
      console.warn(`Anthropic web search failed: ${res.status}`);
      return [];
    }

    const result = (await res.json()) as { content?: { type: string; text?: string; citations?: any[] }[] };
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
    return results;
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
  windowDays: number = 7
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
    });

    if (!res.ok) {
      console.warn(`OpenAI web search failed: ${res.status}`);
      return [];
    }

    const data = (await res.json()) as OpenAIResponse;
    const results = parseSearchItems(openAIText(data));

    // Add cited pages the model didn't list
    for (const { type, url, title } of openAIContent(data).flatMap(part => part.annotations ?? [])) {
      if (type === 'url_citation' && url && !results.some(r => r.url === url)) {
        results.push({ title: title || 'Untitled', url, snippet: '' });
      }
    }

    console.log(`OpenAI web search found ${results.length} items`);
    return results;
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
  windowDays: number
): Promise<WebSearchResult[]> {
  const queries = buildSearchQueries(profile).slice(0, 5); // API limit
  if (queries.length === 0) return [];

  try {
    const res = await fetch('https://api.perplexity.ai/search', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        query: queries,
        max_results: 20, // combined across all queries
        max_tokens_per_page: 200,
        search_recency_filter: windowDays <= 1 ? 'day' : windowDays <= 7 ? 'week' : 'month',
      }),
    });

    if (!res.ok) {
      console.warn(`Perplexity search failed: ${res.status}`);
      return [];
    }

    const data = (await res.json()) as { results?: WebSearchResult[] };
    const seen = new Set<string>();
    const results: WebSearchResult[] = [];
    for (const { title, url, snippet } of data.results || []) {
      if (seen.has(url)) continue;
      seen.add(url);
      results.push({ title, url, snippet: snippet.replace(/\s+/g, ' ').trim() });
    }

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
  windowDays: number = 7,
  preferredProvider?: string | null
): Promise<WebSearchResult[]> {
  if (preferredProvider === null) return [];

  if (preferredProvider) {
    switch (preferredProvider) {
      case 'serper':
        if (keys.serper) {
          const queries = buildSearchQueries(profile);
          return queries.length > 0 ? searchWithSerper(keys.serper, queries, windowDays) : [];
        }
        break;
      case 'perplexity':
        if (keys.perplexity) return searchWithPerplexity(keys.perplexity, profile, windowDays);
        break;
      case 'openai':
        if (keys.openai) return searchWithOpenAI(keys.openai, profile, windowDays);
        break;
      case 'anthropic':
        if (keys.anthropic) return searchWithAnthropic(keys.anthropic, profile, windowDays);
        break;
    }
    console.warn(`Skipping web search: no API key for ${preferredProvider}`);
    return [];
  }

  // Prefer Serper (cheapest, $1/1k)
  if (keys.serper) {
    const queries = buildSearchQueries(profile);
    if (queries.length > 0) {
      return searchWithSerper(keys.serper, queries, windowDays);
    }
  }

  // Try Perplexity (mid-tier)
  if (keys.perplexity) {
    return searchWithPerplexity(keys.perplexity, profile, windowDays);
  }

  // Same search fee as Anthropic, but cheaper tokens
  if (keys.openai) {
    return searchWithOpenAI(keys.openai, profile, windowDays);
  }

  // Fall back to Anthropic's web search tool (most expensive)
  if (keys.anthropic) {
    return searchWithAnthropic(keys.anthropic, profile, windowDays);
  }

  return [];
}

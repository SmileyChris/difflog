import type { ResolvedMapping, ApiKeys } from './sync';
import { completeJson } from './llm';
import { hasSource, LOBSTERS_TAGS, type TrackedItems } from './sources';
import type { WebSearchResult } from './search';

interface Profile extends TrackedItems {
  languages: string[];
  frameworks: string[];
  tools: string[];
  topics: string[];
}

export interface FeedItem {
  title: string;
  url: string;
  discussionUrl?: string; // HN, Lobsters or Lemmy comments
  score?: number;
  source: string;
  date?: number; // epoch ms
}

/** What /api/feeds returns. Clients older or newer than the server may see keys missing. */
export interface Feeds {
  releases?: FeedItem[];
  advisories?: FeedItem[];
  hn?: FeedItem[];
  lobsters?: FeedItem[];
  lemmy?: FeedItem[];
  github?: FeedItem[];
  devto?: FeedItem[];
}

export interface UnmappedItem {
  item: string;
  category: 'language' | 'framework' | 'tool' | 'topic';
}

/** Custom items nobody has looked up sources for yet */
export function getUnmappedItems(profile: Profile): UnmappedItem[] {
  const categories = [
    ['language', profile.languages],
    ['framework', profile.frameworks],
    ['tool', profile.tools],
    ['topic', profile.topics]
  ] as const;
  return categories.flatMap(([category, items]) =>
    (items ?? [])
      .filter(item => !hasSource(item) && !profile.resolvedMappings?.[item])
      .map(item => ({ item, category }))
  );
}

export async function resolveSourcesForItem(
  keys: ApiKeys,
  item: string,
  category: 'language' | 'framework' | 'tool' | 'topic',
  preferredProvider?: string | null,
  model?: string | null,
  onCost?: (usd: number) => void
): Promise<ResolvedMapping | null> {
  const prompt = `You're helping configure a developer news feed. Given the ${category} "${item}", suggest where to find news about it.

Return:
- lobstersTags: the closest Lobste.rs tags, at most 2, only from this list: ${LOBSTERS_TAGS.join(', ')}
- devtoTags: Dev.to tags, at most 3, lowercase without punctuation
- githubRepo: the project's official GitHub repository as "owner/name", or "" if it has none or you aren't sure

Prefer specific tags over broad ones. Use an empty list when nothing fits.`;

  const tags = (description: string) => ({ type: 'array', items: { type: 'string' }, description });
  const schema = {
    type: 'object' as const,
    properties: {
      lobstersTags: tags('Lobste.rs tag names'),
      devtoTags: tags('Dev.to tag names'),
      githubRepo: { type: 'string', description: 'Official GitHub repository as owner/name, or an empty string' }
    },
    required: ['lobstersTags', 'devtoTags', 'githubRepo']
  };

  const result = await completeJson<ResolvedMapping>(keys, prompt, schema, { preferredProvider, model, onCost });

  if (!result) {
    console.warn(`AI source resolution failed for "${item}"`);
    return null;
  }

  return {
    lobstersTags: result.lobstersTags || [],
    devtoTags: result.devtoTags || [],
    ...(result.githubRepo && { githubRepo: result.githubRepo })
  };
}

/**
 * Filter general feed items (HN, Lobsters, Lemmy) for relevance to user's profile.
 * Uses cheapest available LLM to quickly determine which items are worth including.
 */
export async function curateGeneralFeeds(
  keys: ApiKeys,
  items: FeedItem[],
  profile: Profile,
  preferredProvider?: string | null,
  modelOverride?: string | null,
  onCost?: (usd: number) => void
): Promise<FeedItem[]> {
  if (items.length === 0) return [];

  // Build profile context
  const tracking = [
    ...(profile.languages || []),
    ...(profile.frameworks || []),
    ...(profile.tools || []),
  ].join(', ') || 'general programming';
  const interests = (profile.topics || []).join(', ') || 'general tech';

  // Format items with indices for reference
  const itemList = items.map((item, i) =>
    `[${i}] "${item.title}" (${item.source})`
  ).join('\n');

  const prompt = `You're filtering a developer news feed. Select items relevant to this developer's profile.

PROFILE:
- Technologies: ${tracking}
- Interests: ${interests}

RULES:
- Include items directly related to their technologies or interests
- Include major tech news, security alerts, or industry shifts they should know about
- Include interesting technical content even if tangentially related
- Exclude generic business news, politics, or off-topic content
- When in doubt, include it — better to have slightly more than miss something important

ITEMS:
${itemList}

Return the indices of relevant items.`;

  const schema = {
    type: 'object' as const,
    properties: {
      indices: {
        type: 'array',
        items: { type: 'number' },
        description: 'Array of item indices (0-based) that are relevant'
      }
    },
    required: ['indices']
  };

  const result = await completeJson<{ indices: number[] }>(keys, prompt, schema, { preferredProvider, model: modelOverride, onCost });

  if (!result?.indices) {
    console.warn('Feed curation returned no indices, returning all items');
    return items;
  }

  const filtered = [...new Set(result.indices)]
    .filter(i => Number.isInteger(i) && i >= 0 && i < items.length)
    .map(i => items[i]);

  console.log(`Curated ${items.length} items → ${filtered.length} relevant`);
  return filtered;
}

/** Day as YYYY-MM-DD, for telling the model how old something is */
function formatDay(date?: number | string): string {
  if (!date) return '';
  return ` [${typeof date === 'string' ? date : new Date(date).toISOString().slice(0, 10)}]`;
}

export function formatItems(items: FeedItem[]): string {
  return items
    .map(item => {
      // GitHub items: (500 stars on JavaScript GH)
      if (item.source.startsWith('GitHub')) {
        const lang = item.source.match(/\((\w+)\)/)?.[1] || '';
        const langStr = lang ? `${lang} ` : '';
        const scoreStr = item.score != null ? ` (${item.score} stars on ${langStr}GitHub)` : '';
        return `- "${item.title}"${scoreStr} ${item.url}${formatDay(item.date)}`;
      }

      // These sections say what they are, and have no votes
      if (item.source === 'Release' || item.source === 'Security advisory') {
        return `- "${item.title}" ${item.url}${formatDay(item.date)}`;
      }

      // Other items: (100 [HN](discussion-url) pts)
      // Only link the source when discussion URL differs from article URL
      const hasDiscussion = item.discussionUrl && item.discussionUrl !== item.url;
      const sourceStr = hasDiscussion
        ? `[${item.source}](${item.discussionUrl})`
        : item.source;
      const scoreStr = item.score != null ? ` (${item.score} ${sourceStr} pts)` : ` (${sourceStr})`;
      return `- "${item.title}"${scoreStr} ${item.url}${formatDay(item.date)}`;
    })
    .join('\n');
}

export function formatItemsForPrompt(items: FeedItem[]): string {
  if (items.length === 0) return '';

  const sections: [string, (item: FeedItem) => boolean][] = [
    ['', i => !i.source.startsWith('GitHub') && i.source !== 'Release' && i.source !== 'Security advisory'],
    ['### New versions of things the developer tracks\n', i => i.source === 'Release'],
    ['### Security advisories for packages the developer uses\n', i => i.source === 'Security advisory'],
    ['### New GitHub repos (created in this window, sorted by stars)\n', i => i.source.startsWith('GitHub')]
  ];
  const formatted = sections
    .map(([heading, matches]) => [heading, formatItems(items.filter(matches))])
    .filter(([, list]) => list)
    .map(([heading, list]) => heading + list);

  return `## REAL-TIME FEED DATA (Use these as sources — link to actual URLs)\n\n${formatted.join('\n\n')}`;
}

export function formatWebSearchForPrompt(results: WebSearchResult[]): string {
  if (results.length === 0) return '';
  const formatted = results
    .map(r => `- "${r.title}" ${r.url}${formatDay(r.date)}\n  ${r.snippet}`)
    .join('\n');
  return `## WEB SEARCH RESULTS (Additional sources from the web)\n\n${formatted}`;
}

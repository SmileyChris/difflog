---
icon: lucide/sparkles
---

# AI Pipeline

diff·log uses a multi-step AI pipeline to generate personalized diffs. Each step can be powered by a different provider, and all API calls are made directly from the browser using the user's own keys.

## Providers

| Provider | Search | Curation | Synthesis | Default model(s) |
|----------|:------:|:--------:|:---------:|------------------|
| **Anthropic** | ✓ | ✓ | ✓ | Haiku 5.5 (curation), Sonnet 5.6 (search + synthesis); Haiku 5.5 and Opus 5.6 selectable for synthesis |
| **Serper** | ✓ | | | Google News API |
| **Perplexity** | ✓ | | ✓ | Search API (search), Sonar via the Agent API (synthesis); GLM 5.3 selectable |
| **OpenAI** | ✓ | ✓ | ✓ | GPT-6 Luna (search + curation), GPT-6.2 Sol (synthesis); GPT-6 Luna and GPT-6.3 Astra selectable for synthesis |
| **DeepSeek** | | ✓ | ✓ | V4.1 Flash (default); V4 Pro selectable for synthesis |
| **Gemini** | | ✓ | ✓ | 3.5 Flash Lite (default); Helium and 4 Carbon selectable for synthesis |

Users configure API keys for one or more providers, then assign a provider to each pipeline step. Curation and synthesis require a provider; search is optional. Per-step models can be picked from the provider's API key modal; defaults are marked in `src/lib/utils/providers.ts`.

**Superseded models**: `MODEL_SUCCESSORS` in `providers.ts` moves saved picks to a newer model when the old one is retired or the new one costs less. Models that still work but have a pricier successor stay registered as `deprecated`: hidden from new selections, kept for profiles already using them.

## Overview

```mermaid
graph LR
    subgraph Inputs
        P[Profile]
        F[Feeds API]
    end

    subgraph "AI Pipeline"
        H1[Curation: Resolve Sources]
        H2[Curation: Filter Feeds]
        S1[Search: Web Search]
        S2[Synthesis: Generate Diff]
    end

    subgraph "On-Demand"
        T[TLDR: Summarize Article]
    end

    P <--> H1
    H1 --> F
    F --> H2
    P --> S1
    H2 --> S2
    S1 --> S2
    S2 --> D[Diff]
    D -.->|user clicks| T
```

## Pipeline Steps

### 1. Source Resolution (curation provider)

When users add custom languages, frameworks, tools, or topics not in the predefined mappings, the curation provider resolves them to feed sources.

Every built-in choice has its sources in `src/lib/utils/sources.ts`: Lobsters and Dev.to tags, Lemmy communities, where its releases are announced, and the packages to check for security advisories.

**Custom items** (anything not in that map) are resolved via `resolveSourcesForItem()` in `src/lib/utils/feeds.ts`:

```typescript
// Returns structured sources via JSON
{
  lobstersTags: ['unix', 'devops'],
  devtoTags: ['homelab', 'selfhosted'],
  githubRepo: 'home-assistant/core'  // optional, for releases
}
```

Resolved mappings are cached in `profile.resolvedMappings` to avoid repeated API calls.

**Provider fallback** for curation tasks: DeepSeek → Gemini → Anthropic Haiku → OpenAI.

### 2. Feed Curation (curation provider)

General feeds (Hacker News, Lobsters, Lemmy) contain broad tech news. Before including them in the prompt, the curation provider filters for relevance to the user's profile.

**Process** (`curateGeneralFeeds()` in `src/lib/utils/feeds.ts`):

1. Format all HN, Lobsters and Lemmy items with indices
2. Send to curation provider with profile context
3. Provider returns indices of relevant items
4. Only selected items are included in the prompt

This reduces noise while keeping important cross-cutting news (security alerts, major releases).

### 3. Web Search (search provider, optional)

The search provider finds recent news relevant to the user's profile.

**Provider priority:** Serper → Perplexity → OpenAI → Anthropic (cheapest first).

| Provider | Method | Notes |
|----------|--------|-------|
| **Serper** | Google News API queries | Cheapest (~$0.001/request). Builds targeted queries from profile. Time window mapped to `qdr:d/w/m` based on intelligence window. |
| **Perplexity** | Search API (`/search`) | $1/1k requests with the `fast` search type. All queries go in one request. Returns ranked results directly, no LLM involved. |
| **OpenAI** | GPT-6 Luna with `web_search` tool | $10/1k searches plus tokens (max 5 tool calls). |
| **Anthropic** | Sonnet 5.6 with `web_search` tool | Most expensive. Uses Claude's web search tool (max 5 searches). |

**Process** (`searchWeb()` in `src/lib/utils/search.ts`):

1. Build search context from profile (technologies + topics)
2. Execute searches via the selected provider
3. Extract results in structured format: title, URL, snippet
4. Format as `WEB SEARCH RESULTS` section in prompt

Queries take turns between languages, frameworks, topics and tools, so a long list of one doesn't crowd out the rest. Results older than the intelligence window are dropped.

Web search runs in parallel with feed fetching and curation.

### 4. Diff Synthesis (synthesis provider)

The main generation combines all sources into a single prompt for the selected synthesis provider.

| Provider | Default model | Cost (per 1M tokens) |
|----------|---------------|---------------------|
| **DeepSeek** | `deepseek-flash` | $0.30 input / $1.20 output at weekday peak, half that off-peak |
| **Gemini** | `gemini-3.5-flash-lite` | $0.30 input / $2.50 output |
| **Anthropic** | `claude-sonnet-5-6` | $2 input / $10 output |
| **OpenAI** | `gpt-6.2-sol` | $2 input / $10 output |
| **Perplexity** | `perplexity/sonar` | $0.25 input / $2.50 output, plus web search fees |

Prices for every model live in `src/lib/utils/pricing.ts`.

Anthropic and OpenAI calls use structured outputs (`output_config.format` and `text.format`), both for synthesis and for the generic JSON helper `completeJson` (curation, source resolution, TLDR). Sonnet and Opus requests also set `fallbacks: "default"`, so a request declined by a safety classifier is retried on another model. Current models think before answering and that counts toward the output cap, so `llm.ts` adds headroom on top of the depth limit. Other providers use plain text output with system instructions and a title extracted from the first `##` heading.

**Prompt structure** (`buildPrompt()` in `src/lib/utils/prompt.ts`) — split between system and user messages:

```
System message:
  FORMAT instructions (link formatting, score display)
  SECTION GUIDANCE (suggested sections with emoji prefixes)

User message:
  PROFILE (name, technologies, topics, custom focus)
  DEPTH instruction
  WEB SEARCH RESULTS (if available)
  REAL-TIME FEED DATA (curated items with URLs)
  Sources note (no fabrication)
  PREVIOUS DIFF headlines (to avoid repetition)
```

**Output** from the synthesis call: `{ title, content, cost }`. `generateDiff.ts` wraps that into the stored `Diff` record by attaching `id`, `generated_at`, `duration_seconds`, and `window_days`.

### 5. TLDR Summaries (synthesis provider preferred, on-demand)

When a user clicks the TLDR button on a paragraph, the app fetches the linked article and generates a context-aware summary. `summarizeArticle` passes the paragraph's recorded `provider` (the synthesis provider that wrote it) to `completeJson` as the preferred provider; the fallback chain (DeepSeek → Gemini → Anthropic Haiku → OpenAI) is the same as curation if that provider isn't configured.

**Article fetching** (`fetchArticleText()` in `src/lib/utils/tldr.ts`):

1. Try [Jina Reader](https://r.jina.ai/) — free extraction service that returns clean text/markdown
2. Fall back to `/api/fetch-article` — server-side fetch via Cloudflare worker that strips HTML
3. Validate content is real (min 200 chars, no CAPTCHA/login markers)
4. Truncate to ~4000 chars to keep LLM costs low

**Summarization** (`summarizeArticle()` in `src/lib/utils/tldr.ts`):

The prompt includes the paragraph's existing one-liner so the LLM adds depth rather than repeating it. The summary targets 4-6 short paragraphs with concrete details — version numbers, metrics, technical implications.

**Caching**: Summaries are stored in `localStorage` (`difflog-tldrs`) keyed by `profileId → diffId:pIndex`. Cached TLDRs show a persistent gold button. They sync to your other devices, encrypted.

**Cost**: Same as curation tasks (uses `completeJson` with 768 max tokens). Roughly $0.0001-0.002 per TLDR depending on provider.

## Depth Levels

Users select a reading depth that controls how detailed the generated diff will be:

| Level | ID | Prompt Instruction |
|-------|----|--------------------|
| Quick Scan | `quick` | Max 3 sections, 1-2 bullet points each. Headlines and key facts only. Target ~500 words total. |
| Standard Brief | `standard` | 2-4 bullet points per section with key details and context. |
| Deep Dive | `deep` | Comprehensive analysis with background context, implications, and detail per item. |

The depth is passed to the generation prompt via `DEPTH_INSTRUCTIONS` in `src/lib/utils/prompt.ts`.

## Intelligence Window

The time window adapts to when the user last generated a diff:

- **No previous diff**: 7 days
- **Recent diff**: Days since last diff (clamped 1-7)

This is displayed as "Intelligence Window: Past N days" in the diff header.

## Cost Estimates

Costs vary significantly by provider selection. Estimated costs per diff at standard depth:

| Configuration | Search | Curation | Synthesis | Total |
|--------------|--------|----------|-----------|-------|
| **Budget** (Serper + DeepSeek) | ~$0.005 | ~$0.0003 | ~$0.003-0.01 | **~$0.01-0.02** |
| **Mid-range** (Serper + Gemini) | ~$0.005 | ~$0.0004 | ~$0.006-0.02 | **~$0.01-0.03** |
| **Anthropic-only** | ~$0.05 | ~$0.0001 | ~$0.02-0.09 | **~$0.07-0.14** |
| **No search** (DeepSeek) | — | ~$0.0003 | ~$0.003-0.01 | **~$0.003-0.01** |

/**
 * Lightweight LLM abstraction for cheap/fast tasks (curation, classification)
 * Prefers DeepSeek/Gemini when available, falls back to Anthropic Haiku
 */

import type { ApiKeys } from './sync';
import type { DiffPrompt } from './prompt';
import { getDefaultModel } from './providers';
import { calculateLLMCost } from './pricing';
import { callOpenAI, jsonFormat, openAIContent, openAIText, type OpenAIResponse } from './openai';
import { ANTHROPIC_FALLBACK_BETA, parseStructuredOutput, type AnthropicResponse } from './anthropic';

export interface JsonSchema {
  type: 'object';
  properties: Record<string, unknown>;
  required?: string[];
}

interface CompletionOptions {
  maxTokens?: number;
  preferredProvider?: string | null;
  /** Override the default model for the selected provider */
  model?: string | null;
}

/**
 * Room for reasoning on top of the answer itself: current models think by
 * default and those tokens count toward the output cap.
 */
const COMPLETION_THINKING_TOKENS = 4096;
const SYNTHESIS_THINKING_TOKENS = 16384;

const TRUNCATED_MESSAGE = 'Response truncated: the diff exceeded the token limit. Try a shallower depth setting.';

interface GeminiResponse {
  candidates?: { finishReason?: string; content?: { parts?: { text?: string; thought?: boolean }[] } }[];
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
}

function geminiText(data: GeminiResponse): string {
  return (data.candidates?.[0]?.content?.parts ?? [])
    .filter(p => !p.thought)
    .map(p => p.text ?? '')
    .join('');
}

/**
 * Get a JSON completion from the cheapest available LLM.
 * If preferredProvider is set and the key exists, use that provider directly.
 * Otherwise fall back: DeepSeek > Gemini > Anthropic Haiku > OpenAI
 */
export async function completeJson<T>(
  keys: ApiKeys,
  prompt: string,
  schema: JsonSchema,
  options: CompletionOptions = {}
): Promise<T | null> {
  const { maxTokens = 1024, preferredProvider } = options;

  // If a preferred provider is specified and its key exists, use it directly
  if (preferredProvider) {
    switch (preferredProvider) {
      case 'deepseek':
        if (keys.deepseek) return completeWithDeepSeek<T>(keys.deepseek, prompt, schema, maxTokens, options.model);
        break;
      case 'gemini':
        if (keys.gemini) return completeWithGemini<T>(keys.gemini, prompt, schema, maxTokens, options.model);
        break;
      case 'anthropic':
        if (keys.anthropic) return completeWithAnthropic<T>(keys.anthropic, prompt, schema, maxTokens, options.model);
        break;
      case 'openai':
        if (keys.openai) return completeWithOpenAI<T>(keys.openai, prompt, schema, maxTokens, options.model);
        break;
    }
    // Preferred provider key not available — fall through to chain
  }

  // Try DeepSeek first (cheapest)
  if (keys.deepseek) {
    const result = await completeWithDeepSeek<T>(keys.deepseek, prompt, schema, maxTokens);
    if (result !== null) return result;
  }

  // Try Gemini second
  if (keys.gemini) {
    const result = await completeWithGemini<T>(keys.gemini, prompt, schema, maxTokens);
    if (result !== null) return result;
  }

  // Fall back to Anthropic Haiku
  if (keys.anthropic) {
    const result = await completeWithAnthropic<T>(keys.anthropic, prompt, schema, maxTokens);
    if (result !== null) return result;
  }

  if (keys.openai) {
    return completeWithOpenAI<T>(keys.openai, prompt, schema, maxTokens);
  }

  return null;
}

/**
 * DeepSeek API (OpenAI-compatible)
 */
async function completeWithDeepSeek<T>(
  apiKey: string,
  prompt: string,
  schema: JsonSchema,
  maxTokens: number,
  modelOverride?: string | null
): Promise<T | null> {
  try {
    const res = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: modelOverride || getDefaultModel('deepseek', 'curation'),
        max_tokens: maxTokens,
        thinking: { type: 'disabled' },
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content: `Respond with valid JSON matching this schema: ${JSON.stringify(schema)}`
          },
          { role: 'user', content: prompt }
        ],
      }),
    });

    if (!res.ok) {
      console.warn(`DeepSeek API error: ${res.status}`);
      return null;
    }

    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const content = data.choices?.[0]?.message?.content;
    if (!content) return null;

    return JSON.parse(content) as T;
  } catch (e) {
    console.warn('DeepSeek completion error:', e);
    return null;
  }
}

/**
 * Google Gemini API
 */
async function completeWithGemini<T>(
  apiKey: string,
  prompt: string,
  schema: JsonSchema,
  maxTokens: number,
  modelOverride?: string | null
): Promise<T | null> {
  const model = modelOverride || getDefaultModel('gemini', 'curation');
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            maxOutputTokens: maxTokens + COMPLETION_THINKING_TOKENS,
            responseMimeType: 'application/json',
            responseSchema: schema,
            thinkingConfig: { thinkingLevel: 'LOW' },
          },
        }),
      }
    );

    if (!res.ok) {
      console.warn(`Gemini API error: ${res.status}`);
      return null;
    }

    const content = geminiText((await res.json()) as GeminiResponse);
    if (!content) return null;

    return JSON.parse(content) as T;
  } catch (e) {
    console.warn('Gemini completion error:', e);
    return null;
  }
}

/**
 * Anthropic API with structured output
 */
async function completeWithAnthropic<T>(
  apiKey: string,
  prompt: string,
  schema: JsonSchema,
  maxTokens: number,
  modelOverride?: string | null
): Promise<T | null> {
  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({
        model: modelOverride || getDefaultModel('anthropic', 'curation'),
        max_tokens: maxTokens + COMPLETION_THINKING_TOKENS,
        messages: [{ role: 'user', content: prompt }],
        output_config: {
          effort: 'low',
          format: { type: 'json_schema', schema: { ...schema, additionalProperties: false } },
        },
      }),
    });

    if (!res.ok) {
      console.warn(`Anthropic API error: ${res.status}`);
      return null;
    }

    const data = (await res.json()) as AnthropicResponse;
    if (data.stop_reason !== 'end_turn') {
      console.warn(`Anthropic completion stopped early: ${data.stop_reason}`);
      return null;
    }

    return parseStructuredOutput<T>(data);
  } catch (e) {
    console.warn('Anthropic completion error:', e);
    return null;
  }
}

/**
 * OpenAI API with structured output
 */
async function completeWithOpenAI<T>(
  apiKey: string,
  prompt: string,
  schema: JsonSchema,
  maxTokens: number,
  modelOverride?: string | null
): Promise<T | null> {
  try {
    const res = await callOpenAI(apiKey, {
      model: modelOverride || getDefaultModel('openai', 'curation'),
      input: prompt,
      max_output_tokens: maxTokens + COMPLETION_THINKING_TOKENS,
      reasoning: { effort: 'low' },
      text: jsonFormat('result', schema),
    });

    if (!res.ok) {
      console.warn(`OpenAI API error: ${res.status}`);
      return null;
    }

    const data = (await res.json()) as OpenAIResponse;
    const text = openAIText(data);
    if (data.status !== 'completed' || !text) {
      console.warn(`OpenAI completion returned no result: ${data.incomplete_details?.reason ?? data.status}`);
      return null;
    }

    return JSON.parse(text) as T;
  } catch (e) {
    console.warn('OpenAI completion error:', e);
    return null;
  }
}

// ============================================================================
// Diff Synthesis
// ============================================================================

export interface DiffResult {
  title: string;
  content: string;
  cost?: number;
}

interface DiffSchema {
  type: 'object';
  properties: {
    title: { type: 'string'; description: string };
    content: { type: 'string'; description: string };
  };
  required: ['title', 'content'];
  additionalProperties: false;
}

const DIFF_SCHEMA: DiffSchema = {
  type: 'object',
  properties: {
    title: {
      type: 'string',
      description: 'A short, creative title (3-8 words) capturing the main theme of this diff. Plain text, no markdown.'
    },
    content: {
      type: 'string',
      description: 'The full markdown content of the diff. Do not include a date line or # title heading — those are provided separately.'
    }
  },
  required: ['title', 'content'],
  additionalProperties: false
};

/**
 * Strip markdown formatting from a title string.
 */
function stripMarkdownFormatting(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1') // [text](url) → text
    .replace(/\*\*/g, '')                      // bold markers
    .replace(/\*/g, '')                        // italic markers
    .trim();
}

/**
 * Extract and strip an H1 title from diff markdown.
 * Falls back to the first ## heading if no H1 is found.
 */
function extractTitle(markdown: string): { title: string; content: string } {
  // Use `m` flag — LLMs may put preamble before the H1
  const h1Match = markdown.match(/^[ \t]*#(?!#)\s+(.+)$/m);
  if (h1Match) {
    const before = markdown.slice(0, h1Match.index);
    const after = markdown.slice(h1Match.index! + h1Match[0].length).replace(/^\n+/, '');
    return {
      title: stripMarkdownFormatting(h1Match[1]).slice(0, 60),
      content: before + after,
    };
  }
  // Fallback: grab first ## heading text but don't strip it
  const h2Match = markdown.match(/^##\s+(?:\S+\s+)?(.+)$/m);
  return {
    title: h2Match ? stripMarkdownFormatting(h2Match[1]).slice(0, 60) : '',
    content: markdown,
  };
}

/**
 * Synthesize a diff using the specified provider
 */
export async function synthesizeDiff(
  keys: ApiKeys,
  provider: string | null,
  prompt: DiffPrompt,
  maxTokens: number = 8192,
  modelOverride?: string | null
): Promise<DiffResult> {
  // Default to anthropic if no provider specified
  const selectedProvider = provider || 'anthropic';

  switch (selectedProvider) {
    case 'deepseek':
      if (!keys.deepseek) throw new Error('DeepSeek API key not configured');
      return synthesizeWithDeepSeek(keys.deepseek, prompt, maxTokens, modelOverride);

    case 'gemini':
      if (!keys.gemini) throw new Error('Gemini API key not configured');
      return synthesizeWithGemini(keys.gemini, prompt, maxTokens, modelOverride);

    case 'openai':
      if (!keys.openai) throw new Error('OpenAI API key not configured');
      return synthesizeWithOpenAI(keys.openai, prompt, maxTokens, modelOverride);

    case 'perplexity':
      if (!keys.perplexity) throw new Error('Perplexity API key not configured');
      return synthesizeWithPerplexity(keys.perplexity, prompt, maxTokens, modelOverride);

    case 'anthropic':
    default:
      if (!keys.anthropic) throw new Error('Anthropic API key not configured');
      return synthesizeWithAnthropic(keys.anthropic, prompt, maxTokens, modelOverride);
  }
}

/**
 * Anthropic synthesis with structured output
 */
async function synthesizeWithAnthropic(
  apiKey: string,
  prompt: DiffPrompt,
  maxTokens: number,
  modelOverride?: string | null
): Promise<DiffResult> {
  const model = modelOverride || getDefaultModel('anthropic', 'synthesis')!;
  // Haiku has no server-side fallback model
  const useFallback = !model.startsWith('claude-haiku');
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
      ...(useFallback && { 'anthropic-beta': ANTHROPIC_FALLBACK_BETA }),
    },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens + SYNTHESIS_THINKING_TOKENS,
      system: prompt.system,
      messages: [{ role: 'user', content: prompt.user }],
      output_config: {
        effort: 'medium',
        format: { type: 'json_schema', schema: DIFF_SCHEMA },
      },
      ...(useFallback && { fallbacks: 'default' }),
    }),
  });

  if (!res.ok) {
    const err = (await res.json()) as { error?: { message?: string } };
    throw new Error(err.error?.message || `Anthropic API error: ${res.status}`);
  }

  const result = (await res.json()) as AnthropicResponse;

  if (result.stop_reason === 'max_tokens') {
    throw new Error(TRUNCATED_MESSAGE);
  }

  if (result.stop_reason === 'refusal') {
    throw new Error('Claude declined to generate this diff. Try again, or switch synthesis model or provider.');
  }
  if (result.stop_reason === 'schema_enforcement_failed') {
    throw new Error('Claude returned a malformed diff. Please try again.');
  }

  const input = parseStructuredOutput<{ title?: string; content?: string }>(result);
  if (!input?.content) {
    throw new Error('No content returned from Anthropic API');
  }

  const usage = result.usage;
  const cost = usage
    ? calculateLLMCost(model, usage.input_tokens, usage.output_tokens)
    : undefined;

  return {
    title: input.title || '',
    content: input.content,
    cost,
  };
}

/**
 * OpenAI synthesis with structured output
 */
async function synthesizeWithOpenAI(
  apiKey: string,
  prompt: DiffPrompt,
  maxTokens: number,
  modelOverride?: string | null
): Promise<DiffResult> {
  const model = modelOverride || getDefaultModel('openai', 'synthesis')!;
  const res = await callOpenAI(apiKey, {
    model,
    instructions: prompt.system,
    input: prompt.user,
    max_output_tokens: maxTokens + SYNTHESIS_THINKING_TOKENS,
    reasoning: { effort: 'medium' },
    text: jsonFormat('diff', DIFF_SCHEMA),
  });

  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
    throw new Error(err.error?.message || `OpenAI API error: ${res.status}`);
  }

  const result = (await res.json()) as OpenAIResponse;

  if (result.incomplete_details?.reason === 'max_output_tokens') {
    throw new Error(TRUNCATED_MESSAGE);
  }
  if (openAIContent(result).some(part => part.type === 'refusal')) {
    throw new Error('OpenAI declined to generate this diff. Try again, or switch synthesis model or provider.');
  }
  const text = openAIText(result);
  if (result.status !== 'completed' || !text) {
    throw new Error('No content returned from OpenAI API');
  }

  const { title, content } = JSON.parse(text) as { title: string; content: string };

  // output_tokens includes reasoning
  const usage = result.usage;
  const cost = usage
    ? calculateLLMCost(model, usage.input_tokens, usage.output_tokens)
    : undefined;

  return { title, content, cost };
}

/**
 * DeepSeek synthesis with plain text output
 */
async function synthesizeWithDeepSeek(
  apiKey: string,
  prompt: DiffPrompt,
  maxTokens: number,
  modelOverride?: string | null
): Promise<DiffResult> {
  const model = modelOverride || getDefaultModel('deepseek', 'synthesis')!;
  const res = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens + SYNTHESIS_THINKING_TOKENS,
      messages: [
        { role: 'system', content: prompt.system },
        { role: 'user', content: prompt.user }
      ],
    }),
  });

  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
    throw new Error(err.error?.message || `DeepSeek API error: ${res.status}`);
  }

  const result = (await res.json()) as {
    choices?: { finish_reason?: string; message?: { content?: string } }[];
    usage?: { prompt_tokens: number; completion_tokens: number };
  };

  if (result.choices?.[0]?.finish_reason === 'length') {
    throw new Error(TRUNCATED_MESSAGE);
  }

  const content = result.choices?.[0]?.message?.content;
  if (!content) {
    throw new Error('No content returned from DeepSeek API');
  }

  const usage = result.usage;
  const cost = usage
    ? calculateLLMCost(model, usage.prompt_tokens, usage.completion_tokens)
    : undefined;

  const { title, content: stripped } = extractTitle(content);
  return { title, content: stripped, cost };
}

/**
 * Gemini synthesis with plain text output
 */
async function synthesizeWithGemini(
  apiKey: string,
  prompt: DiffPrompt,
  maxTokens: number,
  modelOverride?: string | null
): Promise<DiffResult> {
  const model = modelOverride || getDefaultModel('gemini', 'synthesis')!;
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: prompt.system }],
        },
        contents: [{ parts: [{ text: prompt.user }] }],
        generationConfig: {
          maxOutputTokens: maxTokens + SYNTHESIS_THINKING_TOKENS,
          thinkingConfig: { thinkingLevel: 'MEDIUM' },
        },
      }),
    }
  );

  if (!res.ok) {
    const err = await res.json().catch(() => ({})) as { error?: { message?: string; status?: string } };
    if (res.status === 429 || err.error?.status === 'RESOURCE_EXHAUSTED') {
      throw new Error('Gemini rate limit or quota exceeded. Check your plan at ai.google.dev or switch synthesis provider.');
    }
    throw new Error(err.error?.message || `Gemini API error: ${res.status}`);
  }

  const result = (await res.json()) as GeminiResponse;

  const finishReason = result.candidates?.[0]?.finishReason;
  if (finishReason === 'MAX_TOKENS') {
    throw new Error(TRUNCATED_MESSAGE);
  }

  const content = geminiText(result);
  if (!content) {
    throw new Error('No content returned from Gemini API');
  }

  // Thinking is billed as output but reported separately
  const usage = result.usageMetadata;
  const cost = usage
    ? calculateLLMCost(model, usage.promptTokenCount ?? 0, (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0))
    : undefined;

  const { title, content: stripped } = extractTitle(content);
  return { title, content: stripped, cost };
}

/**
 * Perplexity synthesis via the Agent API, with plain text output
 */
async function synthesizeWithPerplexity(
  apiKey: string,
  prompt: DiffPrompt,
  maxTokens: number,
  modelOverride?: string | null
): Promise<DiffResult> {
  const model = modelOverride || getDefaultModel('perplexity', 'synthesis')!;
  const res = await fetch('https://api.perplexity.ai/v1/agent', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      instructions: prompt.system,
      input: prompt.user,
      max_output_tokens: maxTokens + SYNTHESIS_THINKING_TOKENS,
      tools: [{ type: 'web_search' }],
    }),
  });

  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
    throw new Error(err.error?.message || `Perplexity API error: ${res.status}`);
  }

  const result = (await res.json()) as {
    status?: string;
    incomplete_details?: { reason?: string } | null;
    output?: { type: string; content?: { type: string; text?: string }[] }[];
    usage?: { input_tokens: number; output_tokens: number; cost?: { total_cost?: number } };
  };

  if (result.incomplete_details?.reason === 'max_output_tokens') {
    throw new Error(TRUNCATED_MESSAGE);
  }
  if (result.status && result.status !== 'completed') {
    throw new Error(`Perplexity response ${result.status}. Please try again.`);
  }

  // One item per step; the answer is the last message
  const content = result.output
    ?.filter(o => o.type === 'message').at(-1)
    ?.content?.filter(c => c.type === 'output_text').map(c => c.text ?? '').join('');
  if (!content) {
    throw new Error('No content returned from Perplexity API');
  }

  // Reported cost includes web search fees
  const usage = result.usage;
  const cost = usage
    ? usage.cost?.total_cost ?? calculateLLMCost(model, usage.input_tokens, usage.output_tokens)
    : undefined;

  const { title, content: stripped } = extractTitle(content);
  return { title, content: stripped, cost };
}

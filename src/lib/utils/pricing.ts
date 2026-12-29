/**
 * API pricing for cost estimation
 * Prices in USD per unit (tokens in millions, searches in thousands)
 */

import { resolveModel } from './providers';
import type { ProviderStep } from './providers';

// Model pricing (USD per 1M tokens). Deprecated entries retained so profiles
// still using them get accurate estimates.
const MODEL_PRICING: Record<string, { inputPer1M: number; outputPer1M: number }> = {
  // Anthropic
  'claude-haiku-5-5':     { inputPer1M: 0.10, outputPer1M: 0.50 },  // prompts up to 100K tokens
  'claude-sonnet-5-6':    { inputPer1M: 2,    outputPer1M: 10 },
  'claude-opus-5-6':      { inputPer1M: 4,    outputPer1M: 20 },
  // OpenAI (prompts up to 272K tokens)
  'gpt-6-luna':           { inputPer1M: 0.10, outputPer1M: 0.50 },
  'gpt-6.2-sol':          { inputPer1M: 2,    outputPer1M: 10 },
  'gpt-6.3-astra':        { inputPer1M: 8,    outputPer1M: 40 },
  // DeepSeek (weekday peak rates; off-peak is half)
  'deepseek-flash':       { inputPer1M: 0.30, outputPer1M: 1.20 },
  'deepseek-v4-pro':      { inputPer1M: 1.32, outputPer1M: 3.96 },
  // Gemini
  'gemini-3.5-flash-lite':  { inputPer1M: 0.30, outputPer1M: 2.50 },
  'gemini-helium':          { inputPer1M: 1.50, outputPer1M: 7.50 },
  'gemini-4-carbon':        { inputPer1M: 4.00, outputPer1M: 20.00 },
  'gemini-3.1-flash-lite':  { inputPer1M: 0.25, outputPer1M: 1.50 },   // legacy
  'gemini-3-flash-preview': { inputPer1M: 0.50, outputPer1M: 3.00 },   // legacy
  'gemini-3.1-pro-preview': { inputPer1M: 2.00, outputPer1M: 12.00 },  // legacy
  // Perplexity Agent API
  'perplexity/sonar':     { inputPer1M: 0.25, outputPer1M: 2.50 },
  'perplexity/glm-5.3':   { inputPer1M: 1.40, outputPer1M: 4.40 },
};

// Provider search pricing, and how many billed requests a diff typically makes
const SEARCH_PRICING: Record<string, { perRequest: number; perDiff: number }> = {
  serper:     { perRequest: 0.001, perDiff: 5 },  // $1/1k (2500 free)
  perplexity: { perRequest: 0.001, perDiff: 1 },  // Search API "fast", $1/1k; all queries go in one request
  openai:     { perRequest: 0.01,  perDiff: 5 },  // web_search tool, $10/1k
  anthropic:  { perRequest: 0.01,  perDiff: 5 },  // Via Sonnet web_search tool
};

/** Typical search fee for one diff. Model tokens for OpenAI and Anthropic come on top. */
export function estimateSearchCost(provider: string): number {
  return calculateSearchCost(provider, SEARCH_PRICING[provider]?.perDiff ?? 0);
}

/**
 * Calculate search cost
 */
export function calculateSearchCost(provider: string, requestCount = 1): number {
  const pricing = SEARCH_PRICING[provider];
  if (!pricing) return 0;
  return requestCount * pricing.perRequest;
}

/**
 * Look up token pricing for a model.
 */
export function getModelPricing(model: string): { inputPer1M: number; outputPer1M: number } | null {
  return MODEL_PRICING[model] ?? null;
}

/**
 * Typical token usage per step, used for cost previews next to model options.
 */
export const TYPICAL_USAGE: Record<ProviderStep, { input: number; output: number }> = {
  search: { input: 0, output: 0 },
  curation: { input: 2500, output: 600 }, // about 80 headlines, and some reasoning
  synthesis: { input: 7000, output: 6000 }, // sources in, diff and reasoning out
};

/**
 * Estimate per-diff cost for a single model used at a given step.
 */
export function estimateModelStepCost(model: string, step: ProviderStep): number {
  const u = TYPICAL_USAGE[step];
  return calculateLLMCost(model, u.input, u.output);
}

/**
 * Calculate LLM cost for a given model
 */
export function calculateLLMCost(
  model: string,
  inputTokens: number,
  outputTokens: number
): number {
  const pricing = MODEL_PRICING[model];
  if (!pricing) return 0;
  return (inputTokens * pricing.inputPer1M + outputTokens * pricing.outputPer1M) / 1_000_000;
}

/**
 * Estimate total diff cost based on provider selections and optional model overrides
 */
export function estimateDiffCost(selections: {
  search?: string | null;
  curation?: string | null;
  synthesis?: string | null;
}, models?: {
  search?: string | null;
  curation?: string | null;
  synthesis?: string | null;
}): { min: number; max: number; breakdown: string[] } {
  const breakdown: string[] = [];
  let min = 0;
  let max = 0;

  if (selections.search) {
    const cost = estimateSearchCost(selections.search);
    min += cost;
    max += cost;
    breakdown.push(`Search (${selections.search}): ~$${cost.toFixed(4)}`);
  }

  if (selections.curation) {
    const model = resolveModel(selections.curation, 'curation', models);
    if (model) {
      const cost = estimateModelStepCost(model, 'curation');
      min += cost;
      max += cost * 2;
      breakdown.push(`Curation (${model}): ~$${cost.toFixed(4)}`);
    }
  }

  // Synthesis: output depends on depth
  if (selections.synthesis) {
    const model = resolveModel(selections.synthesis, 'synthesis', models);
    if (model) {
      const minCost = calculateLLMCost(model, 5000, 3000);
      const maxCost = calculateLLMCost(model, 10_000, 16_000);
      min += minCost;
      max += maxCost;
      breakdown.push(`Synthesis (${model}): $${minCost.toFixed(4)}-${maxCost.toFixed(4)}`);
    }
  }

  return { min, max, breakdown };
}

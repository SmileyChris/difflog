/**
 * Shared Anthropic Messages API helpers
 */

/** Beta header for `fallbacks: 'default'`: a request declined by a safety
 *  classifier is retried on another model instead of failing. Sonnet/Opus only. */
export const ANTHROPIC_FALLBACK_BETA = 'server-side-fallback-2026-07-01';

export interface AnthropicResponse {
  content?: { type: string; text?: string }[];
  stop_reason?: string;
  usage?: { input_tokens: number; output_tokens: number };
}

/**
 * Parse the JSON answer of a structured-output response. Thinking blocks can
 * come first, and a fallback can leave partial text, so read the last text block.
 */
export function parseStructuredOutput<T>(response: AnthropicResponse): T | null {
  const text = response.content?.filter(b => b.type === 'text').at(-1)?.text;
  return text ? JSON.parse(text) as T : null;
}

/**
 * Provider capabilities and configuration
 */

import type { ProviderSelections, ModelSelections } from '../types/sync';

export type ProviderStep = 'search' | 'curation' | 'synthesis';

export interface ProviderModelOption {
  id: string;       // API model ID (e.g. 'claude-opus-5-6')
  label: string;    // Display name (e.g. 'Opus 5.6')
  isDefault: boolean;
  /** Hide from new selections; still usable if profile already picked it. */
  deprecated?: boolean;
}

export interface ProviderConfig {
  id: string;
  name: string;
  label: string;  // CLI-friendly display name (e.g. "Anthropic (Claude)")
  capabilities: ProviderStep[];
  /** Available models per step. Providers with no model choice (Serper) omit this. */
  models?: Partial<Record<ProviderStep, ProviderModelOption[]>>;
  keyPlaceholder: string;
  keyPrefix?: string;  // For validation hint (e.g., "sk-ant-")
  docsUrl?: string;
}

export const PROVIDERS: Record<string, ProviderConfig> = {
  anthropic: {
    id: 'anthropic',
    name: 'Anthropic',
    label: 'Anthropic (Claude)',
    capabilities: ['search', 'curation', 'synthesis'],
    models: {
      search: [
        { id: 'claude-sonnet-5-6', label: 'Sonnet 5.6', isDefault: true },
      ],
      curation: [
        { id: 'claude-haiku-5-5', label: 'Haiku 5.5', isDefault: true },
      ],
      synthesis: [
        { id: 'claude-haiku-5-5', label: 'Haiku 5.5', isDefault: false },
        { id: 'claude-sonnet-5-6', label: 'Sonnet 5.6', isDefault: true },
        { id: 'claude-opus-5-6', label: 'Opus 5.6', isDefault: false },
      ],
    },
    keyPlaceholder: 'sk-ant-...',
    keyPrefix: 'sk-ant-',
    docsUrl: 'https://console.anthropic.com/',
  },
  serper: {
    id: 'serper',
    name: 'Serper',
    label: 'Serper (web search)',
    capabilities: ['search'],
    keyPlaceholder: 'API key',
    docsUrl: 'https://serper.dev/api-keys',
  },
  perplexity: {
    id: 'perplexity',
    name: 'Perplexity',
    label: 'Perplexity',
    capabilities: ['search', 'synthesis'],
    models: {
      // Search uses the Search API directly, so there is no model to pick
      synthesis: [
        { id: 'perplexity/sonar', label: 'Sonar', isDefault: true },
        { id: 'perplexity/glm-5.3', label: 'GLM 5.3', isDefault: false },
      ],
    },
    keyPlaceholder: 'pplx-...',
    keyPrefix: 'pplx-',
    docsUrl: 'https://www.perplexity.ai/settings/api',
  },
  openai: {
    id: 'openai',
    name: 'OpenAI',
    label: 'OpenAI (GPT)',
    capabilities: ['search', 'curation', 'synthesis'],
    models: {
      search: [
        { id: 'gpt-6-luna', label: 'GPT-6 Luna', isDefault: true },
      ],
      curation: [
        { id: 'gpt-6-luna', label: 'GPT-6 Luna', isDefault: true },
      ],
      synthesis: [
        { id: 'gpt-6-luna', label: 'GPT-6 Luna', isDefault: false },
        { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', isDefault: true },
        { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra', isDefault: false },
      ],
    },
    keyPlaceholder: 'sk-...',
    keyPrefix: 'sk-',
    docsUrl: 'https://platform.openai.com/api-keys',
  },
  deepseek: {
    id: 'deepseek',
    name: 'DeepSeek',
    label: 'DeepSeek',
    capabilities: ['curation', 'synthesis'],
    models: {
      curation: [
        { id: 'deepseek-flash', label: 'V4.1 Flash', isDefault: true },
      ],
      synthesis: [
        { id: 'deepseek-flash', label: 'V4.1 Flash', isDefault: true },
        { id: 'deepseek-v4-pro', label: 'V4 Pro', isDefault: false },
      ],
    },
    keyPlaceholder: 'sk-...',
    docsUrl: 'https://platform.deepseek.com/',
  },
  gemini: {
    id: 'gemini',
    name: 'Gemini',
    label: 'Google Gemini',
    capabilities: ['curation', 'synthesis'],
    models: {
      // Legacy entries still work and are cheaper than their successors, so
      // profiles that picked them keep them rather than being moved.
      curation: [
        { id: 'gemini-3.5-flash-lite', label: '3.5 Flash Lite', isDefault: true },
        { id: 'gemini-3.1-flash-lite', label: '3.1 Flash Lite', isDefault: false, deprecated: true }, // shuts down 2027-05-07
        { id: 'gemini-3-flash-preview', label: '3 Flash', isDefault: false, deprecated: true },
      ],
      synthesis: [
        { id: 'gemini-3.5-flash-lite', label: '3.5 Flash Lite', isDefault: true },
        { id: 'gemini-helium', label: 'Helium', isDefault: false },
        { id: 'gemini-4-carbon', label: '4 Carbon', isDefault: false },
        { id: 'gemini-3.1-flash-lite', label: '3.1 Flash Lite', isDefault: false, deprecated: true }, // shuts down 2027-05-07
        { id: 'gemini-3-flash-preview', label: '3 Flash', isDefault: false, deprecated: true },
        { id: 'gemini-3.1-pro-preview', label: '3.1 Pro', isDefault: false, deprecated: true },
      ],
    },
    keyPlaceholder: 'AI...',
    docsUrl: 'https://aistudio.google.com/apikey',
  },
};

/**
 * Saved model picks that move to a newer model automatically. Only for models
 * that are retired by their provider, or whose successor costs less; anything
 * else stays in PROVIDERS marked `deprecated` so a user's costs never rise
 * without them choosing it.
 */
const MODEL_SUCCESSORS: Record<string, string> = {
  'claude-haiku-4-5': 'claude-haiku-5-5',
  'claude-sonnet-4-5': 'claude-sonnet-5-6',
  'claude-sonnet-4-6': 'claude-sonnet-5-6',
  'claude-opus-4-7': 'claude-opus-5-6',
  'deepseek-chat': 'deepseek-flash',
  'deepseek-v4-flash': 'deepseek-flash',
  'gemini-2.5-flash': 'gemini-3.5-flash-lite',
  'sonar-pro': 'perplexity/sonar',
  'sonar-reasoning-pro': 'perplexity/sonar',
};

/** Replace a superseded model ID with its successor; other IDs pass through. */
export function upgradeModelId(modelId: string): string {
  return MODEL_SUCCESSORS[modelId] ?? modelId;
}

export const PROVIDER_LIST = Object.values(PROVIDERS);
export const PROVIDER_IDS = Object.keys(PROVIDERS) as (keyof typeof PROVIDERS)[];

/** CLI-friendly display labels derived from PROVIDERS */
export const PROVIDER_LABELS: Record<string, string> = Object.fromEntries(
  PROVIDER_LIST.map(p => [p.id, p.label])
);

/**
 * Step configuration with labels and requirements
 */
export interface StepConfig {
  id: ProviderStep;
  label: string;
  description: string;
  required: boolean;
}

export const STEPS: StepConfig[] = [
  {
    id: 'search',
    label: 'Web Search',
    description: 'Find recent news and announcements',
    required: false,  // Can generate without search
  },
  {
    id: 'curation',
    label: 'Feed Curation',
    description: 'Filter feeds for relevance',
    required: true,
  },
  {
    id: 'synthesis',
    label: 'Diff Synthesis',
    description: 'Generate the final diff',
    required: true,   // Must have this
  },
];

/**
 * Get providers that support a given step
 */
export function getProvidersForStep(step: ProviderStep): ProviderConfig[] {
  return PROVIDER_LIST.filter(p => p.capabilities.includes(step));
}

/**
 * Check if all required steps have a provider with a key
 */
export function isConfigurationComplete(
  keys: Record<string, string | undefined>,
  selections: Record<ProviderStep, string | null>
): boolean {
  for (const step of STEPS) {
    if (!step.required) continue;

    const selectedProvider = selections[step.id];
    if (!selectedProvider) return false;

    const hasKey = !!keys[selectedProvider];
    if (!hasKey) return false;
  }
  return true;
}

/**
 * Get available providers for a step (those with keys)
 */
export function getAvailableProvidersForStep(
  step: ProviderStep,
  keys: Record<string, string | undefined>
): ProviderConfig[] {
  return getProvidersForStep(step).filter(p => !!keys[p.id]);
}

export type { ProviderSelections, ModelSelections } from '../types/sync';

export const DEFAULT_SELECTIONS: ProviderSelections = {
  search: null,
  curation: null,
  synthesis: null,
};

export const DEFAULT_MODEL_SELECTIONS: ModelSelections = {
  search: null,
  curation: null,
  synthesis: null,
};

/**
 * Get the default model ID for a provider+step combination.
 */
export function getDefaultModel(providerId: string, step: ProviderStep): string | null {
  const models = PROVIDERS[providerId]?.models?.[step];
  return models?.find(m => m.isDefault)?.id ?? models?.[0]?.id ?? null;
}

/**
 * Get models available for a provider+step combination.
 */
export function getModelsForStep(providerId: string, step: ProviderStep): ProviderModelOption[] {
  return PROVIDERS[providerId]?.models?.[step] ?? [];
}

/**
 * Resolve the effective model for a step: explicit override (upgraded to its
 * successor if superseded, and still registered)
 * > default from provider > null. Orphaned model ids (removed from PROVIDERS)
 * silently fall back to the current default so the API call doesn't 404 with a
 * stale name.
 */
export function resolveModel(
  providerId: string | null | undefined,
  step: ProviderStep,
  modelSelections?: ModelSelections | null,
): string | null {
  if (!providerId) return null;
  const saved = modelSelections?.[step];
  if (saved) {
    const stored = upgradeModelId(saved);
    const known = PROVIDERS[providerId]?.models?.[step]?.some(m => m.id === stored);
    if (known) return stored;
  }
  return getDefaultModel(providerId, step);
}

/**
 * True if the model is registered as deprecated for the given step.
 */
export function isModelDeprecated(providerId: string, step: ProviderStep, modelId: string): boolean {
  return PROVIDERS[providerId]?.models?.[step]?.find(m => m.id === modelId)?.deprecated === true;
}

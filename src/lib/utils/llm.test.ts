import { afterEach, describe, expect, mock, test } from 'bun:test';
import { completeJson, synthesizeDiff } from './llm';
import { getModelPricing } from './pricing';
import { PROVIDER_LIST, getDefaultModel, resolveModel } from './providers';
import { searchWithOpenAI, searchWithPerplexity, searchWeb } from './search';

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

function mockFetch(response: unknown) {
  const calls: { url: string; headers: Record<string, string>; body: any }[] = [];
  globalThis.fetch = mock((url: string, init: any) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return Promise.resolve({ ok: true, json: () => Promise.resolve(response) });
  }) as any;
  return calls;
}

const prompt = { system: 'sys', user: 'usr' } as any;
const diffJson = JSON.stringify({ title: 'T', content: 'C' });

describe('model registry', () => {
  test('every model has pricing and each step one default', () => {
    for (const provider of PROVIDER_LIST) {
      for (const models of Object.values(provider.models ?? {})) {
        expect(models!.filter(m => m.isDefault)).toHaveLength(1);
        for (const m of models!) expect(getModelPricing(m.id), m.id).not.toBeNull();
      }
    }
  });

  test('superseded picks move to a registered successor in the same tier', () => {
    expect(resolveModel('anthropic', 'synthesis', { synthesis: 'claude-opus-4-7' })).toBe('claude-opus-5-6');
    expect(resolveModel('anthropic', 'curation', { curation: 'claude-haiku-4-5' })).toBe('claude-haiku-5-5');
    expect(resolveModel('deepseek', 'synthesis', { synthesis: 'deepseek-v4-flash' })).toBe('deepseek-flash');
    expect(resolveModel('perplexity', 'synthesis', { synthesis: 'sonar-reasoning-pro' })).toBe('perplexity/sonar');
  });

  test('cheaper legacy picks are kept, unknown ones use the default', () => {
    expect(resolveModel('gemini', 'synthesis', { synthesis: 'gemini-3-flash-preview' })).toBe('gemini-3-flash-preview');
    expect(resolveModel('gemini', 'synthesis', { synthesis: 'nope' })).toBe(getDefaultModel('gemini', 'synthesis'));
  });
});

describe('Anthropic', () => {
  test('synthesis uses structured output, never forced tool_choice', async () => {
    const calls = mockFetch({
      stop_reason: 'end_turn',
      content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: diffJson }],
      usage: { input_tokens: 1_000_000, output_tokens: 1_000_000 },
    });
    const result = await synthesizeDiff({ anthropic: 'k' }, 'anthropic', prompt, 8192, 'claude-opus-5-6');
    expect(result).toEqual({ title: 'T', content: 'C', cost: 24 });
    const { body, headers } = calls[0];
    expect(body.tool_choice).toBeUndefined();
    expect(body.output_config.format.type).toBe('json_schema');
    expect(body.max_tokens).toBeGreaterThan(8192);
    expect(body.fallbacks).toBe('default');
    expect(headers['anthropic-beta']).toBeDefined();
  });

  test('Haiku synthesis sends no fallbacks', async () => {
    const calls = mockFetch({ stop_reason: 'end_turn', content: [{ type: 'text', text: diffJson }] });
    await synthesizeDiff({ anthropic: 'k' }, 'anthropic', prompt, 8192, 'claude-haiku-5-5');
    expect(calls[0].body.fallbacks).toBeUndefined();
    expect(calls[0].headers['anthropic-beta']).toBeUndefined();
  });

  test.each(['refusal', 'schema_enforcement_failed', 'max_tokens'])('synthesis rejects on %s', async (stop_reason: string) => {
    mockFetch({ stop_reason, content: [{ type: 'text', text: '{"title": "par' }] });
    expect(synthesizeDiff({ anthropic: 'k' }, 'anthropic', prompt)).rejects.toThrow(/declined|malformed|truncated/);
  });

  test('completion returns null when stopped early', async () => {
    mockFetch({ stop_reason: 'max_tokens', content: [{ type: 'text', text: '{}' }] });
    expect(await completeJson({ anthropic: 'k' }, 'p', { type: 'object', properties: {} })).toBeNull();
  });
});

test('DeepSeek curation turns thinking off', async () => {
  const calls = mockFetch({ choices: [{ message: { content: '{"a":1}' } }] });
  expect(await completeJson<any>({ deepseek: 'k' }, 'p', { type: 'object', properties: {} })).toEqual({ a: 1 });
  expect(calls[0].body).toMatchObject({ model: 'deepseek-flash', thinking: { type: 'disabled' } });
});

test('Gemini uses thinkingLevel, skips thought parts and bills thinking', async () => {
  const calls = mockFetch({
    candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'hmm', thought: true }, { text: '# T\n\nBody' }] } }],
    usageMetadata: { promptTokenCount: 0, candidatesTokenCount: 500_000, thoughtsTokenCount: 500_000 },
  });
  const result = await synthesizeDiff({ gemini: 'k' }, 'gemini', prompt);
  expect(result).toEqual({ title: 'T', content: 'Body', cost: 2.5 });
  expect(calls[0].body.generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'MEDIUM' });
});

describe('Perplexity', () => {
  test('synthesis uses the Agent API and its reported cost', async () => {
    const calls = mockFetch({
      status: 'completed',
      output: [
        { type: 'search_results', results: [] },
        { type: 'message', content: [{ type: 'output_text', text: '# T\n\nBody' }] },
      ],
      usage: { input_tokens: 1, output_tokens: 1, cost: { total_cost: 0.02 } },
    });
    const result = await synthesizeDiff({ perplexity: 'k' }, 'perplexity', prompt);
    expect(result).toEqual({ title: 'T', content: 'Body', cost: 0.02 });
    expect(calls[0].url).toBe('https://api.perplexity.ai/v1/agent');
    expect(calls[0].body).toMatchObject({ model: 'perplexity/sonar', instructions: 'sys', input: 'usr' });
  });

  test('synthesis rejects a truncated response', async () => {
    mockFetch({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [] });
    expect(synthesizeDiff({ perplexity: 'k' }, 'perplexity', prompt)).rejects.toThrow('truncated');
  });

  test('search dedupes results and caps queries at five', async () => {
    const calls = mockFetch({ results: [
      { title: 'A', url: 'https://a', snippet: 'one\n\ntwo' },
      { title: 'A again', url: 'https://a', snippet: 'dup' },
      { title: 'Old', url: 'https://old', snippet: 'x', date: '2020-01-01' },
    ] });
    let cost = 0;
    const results = await searchWithPerplexity('k', {
      languages: ['Rust', 'Go', 'Zig'], frameworks: ['React'], topics: ['AI', 'Security'],
    }, { windowDays: 2, onCost: usd => { cost += usd; } });
    expect(results).toEqual([{ title: 'A', url: 'https://a', snippet: 'one two' }]);
    expect(calls[0].body.query).toHaveLength(5);
    expect(calls[0].body.search_type).toBe('fast');
    const start = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10).split('-');
    expect(calls[0].body.search_after_date_filter).toBe(`${start[1]}/${start[2]}/${start[0]}`);
    expect(cost).toBeCloseTo(0.001); // one request, however many queries
  });
});

describe('OpenAI', () => {
  const message = (...content: object[]) => ({ type: 'message', content });
  const text = (t: string, annotations: object[] = []) => ({ type: 'output_text', text: t, annotations });

  test('synthesis sends a strict schema, opts out of storage and reports cost', async () => {
    const calls = mockFetch({
      status: 'completed',
      output: [{ type: 'reasoning' }, message(text(diffJson))],
      usage: { input_tokens: 1_000_000, output_tokens: 1_000_000 },
    });
    expect(await synthesizeDiff({ openai: 'k' }, 'openai', prompt)).toEqual({ title: 'T', content: 'C', cost: 12 });
    const { url, body } = calls[0];
    expect(url).toBe('https://api.openai.com/v1/responses');
    expect(body).toMatchObject({ model: 'gpt-6.2-sol', instructions: 'sys', input: 'usr', store: false });
    const { strict, schema } = body.text.format;
    expect(strict).toBe(true);
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required.sort()).toEqual(Object.keys(schema.properties).sort());
  });

  test('synthesis rejects refusals and truncation', async () => {
    mockFetch({ status: 'completed', output: [message({ type: 'refusal', refusal: 'no' })] });
    await expect(synthesizeDiff({ openai: 'k' }, 'openai', prompt)).rejects.toThrow('declined');
    mockFetch({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [] });
    await expect(synthesizeDiff({ openai: 'k' }, 'openai', prompt)).rejects.toThrow('truncated');
  });

  test('completion works as the only key and returns null when incomplete', async () => {
    const calls = mockFetch({ status: 'completed', output: [message(text('{"a":1}'))] });
    expect(await completeJson<any>({ openai: 'k' }, 'p', { type: 'object', properties: {} })).toEqual({ a: 1 });
    expect(calls[0].body.model).toBe('gpt-6-luna');
    mockFetch({ status: 'incomplete', output: [message(text('{"a":'))] });
    expect(await completeJson({ openai: 'k' }, 'p', { type: 'object', properties: {} })).toBeNull();
  });

  test('search merges listed items with extra citations', async () => {
    const calls = mockFetch({ status: 'completed', output: [
      { type: 'web_search_call' },
      message(text('ITEM: "A" | https://a | About A', [
        { type: 'url_citation', url: 'https://a', title: 'A' },
        { type: 'url_citation', url: 'https://b', title: 'B' },
      ])),
    ] });
    expect(await searchWithOpenAI('k', { languages: ['Rust'] }, { windowDays: 7 })).toEqual([
      { title: 'A', url: 'https://a', snippet: 'About A' },
      { title: 'B', url: 'https://b', snippet: '' },
    ]);
    expect(calls[0].body).toMatchObject({ tools: [{ type: 'web_search' }], max_tool_calls: 5 });
  });

  test('search is skipped when turned off or when the chosen provider has no key', async () => {
    const calls = mockFetch({});
    expect(await searchWeb({ serper: 's' }, { languages: ['Rust'] }, null)).toEqual([]);
    expect(await searchWeb({ serper: 's' }, { languages: ['Rust'] }, 'openai')).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  test('search honours the selected provider', async () => {
    const calls = mockFetch({ status: 'completed', output: [] });
    await searchWeb({ openai: 'k', serper: 's' }, { languages: ['Rust'] }, 'openai');
    expect(calls[0].url).toContain('api.openai.com');
  });
});

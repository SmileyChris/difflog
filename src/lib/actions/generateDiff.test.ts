import { afterEach, describe, expect, test } from 'bun:test';
import { clearStageCache, generateDiffContent, type GenerateOptions } from './generateDiff';

const realFetch = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = realFetch;
	clearStageCache();
});

/** Answer every provider with something usable and record which hosts were called. */
function mockProviders(): string[] {
	const hosts: string[] = [];
	globalThis.fetch = (async (input: string, init?: RequestInit) => {
		const url = new URL(input, 'http://app.local');
		const body = init?.body ? JSON.parse(String(init.body)) : {};
		if (url.pathname === '/api/feeds') {
			return Response.json({ feeds: { hn: [{ title: 'Rust news', url: 'https://r', source: 'HN' }] } });
		}
		hosts.push(url.host);
		if (url.host === 'google.serper.dev') return Response.json({ news: [] });
		const diff = { title: 'T', content: 'C' };
		const answer = JSON.stringify({ ...diff, indices: [0], lobstersTags: ['x'], devtoTags: ['x'], githubRepo: '' });
		if (url.host === 'api.openai.com') {
			return Response.json({
				status: 'completed',
				output: [{ type: 'message', content: [{ type: 'output_text', text: body.tools ? '' : answer }] }],
				usage: { input_tokens: 1, output_tokens: 1 },
			});
		}
		if (url.host === 'api.deepseek.com') {
			return Response.json({ choices: [{ finish_reason: 'stop', message: { content: answer } }] });
		}
		return Response.json({ stop_reason: 'end_turn', content: [{ type: 'text', text: answer }], usage: { input_tokens: 1, output_tokens: 1 } });
	}) as unknown as typeof fetch;
	return hosts;
}

function options(profile: Partial<GenerateOptions['profile']>): GenerateOptions {
	return {
		profile: { name: 'T', languages: ['Rust'], frameworks: [], tools: [], topics: [], depth: 'quick', ...profile },
		selectedDepth: 'quick',
		lastDiffDate: null,
	};
}

const allKeys = { anthropic: 'a', openai: 'o', deepseek: 'd', serper: 's' };

describe('provider choices', () => {
	test('each step calls only the provider chosen for it', async () => {
		const hosts = mockProviders();
		await generateDiffContent(options({
			apiKeys: allKeys,
			providerSelections: { search: 'openai', curation: 'anthropic', synthesis: 'openai' },
		}));
		expect(hosts.sort()).toEqual(['api.anthropic.com', 'api.openai.com', 'api.openai.com']);
	});

	test('search turned off makes no search call', async () => {
		const hosts = mockProviders();
		await generateDiffContent(options({
			apiKeys: allKeys,
			providerSelections: { search: null, curation: 'deepseek', synthesis: 'openai' },
		}));
		expect(hosts.sort()).toEqual(['api.deepseek.com', 'api.openai.com']);
	});

	test('custom items are resolved without an Anthropic key', async () => {
		mockProviders();
		let mappings: Record<string, any> = {};
		await generateDiffContent({
			...options({
				languages: ['Gleam'],
				apiKeys: { openai: 'o' },
				providerSelections: { search: null, curation: 'openai', synthesis: 'openai' },
			}),
			onMappingsResolved: (m) => { mappings = m; },
		});
		expect(mappings.Gleam.devtoTags).toEqual(['x']);
	});
});

describe('sources', () => {
	const setup = { apiKeys: { openai: 'o' }, providerSelections: { search: null, curation: 'openai', synthesis: 'openai' } };

	test('no sources at all is an error, not a made-up diff', async () => {
		const hosts = mockProviders();
		const answer = globalThis.fetch;
		globalThis.fetch = (async (input: string, init?: RequestInit) =>
			String(input).endsWith('/api/feeds') ? new Response('', { status: 500 }) : answer(input, init)) as unknown as typeof fetch;
		await expect(generateDiffContent(options(setup))).rejects.toThrow('No news sources');
		expect(hosts).toEqual([]);
	});

	test('cost includes curation as well as the diff', async () => {
		mockProviders();
		const { diff } = await generateDiffContent(options(setup));
		const synthesis = (2 + 10) / 1e6, curation = (0.1 + 0.5) / 1e6;
		expect(diff.cost).toBeCloseTo(synthesis + curation, 10);
	});
});

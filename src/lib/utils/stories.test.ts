import { describe, expect, test } from 'bun:test';
import { normalizeStories } from './stories';
import { extractParagraphs, renderMarkdown } from './markdown';

const cards = (md: string) => extractParagraphs(renderMarkdown(normalizeStories(md))).map((p) => p.text);
const A = '**[Alpha](https://a.com)** (142 [HN](https://news.ycombinator.com/item?id=1) pts)';
const B = '**[Beta](https://b.com)**';

describe('normalizeStories', () => {
	const two = (md: string) => {
		const found = cards(`Summary.\n\n## News\n${md}`);
		expect(found).toHaveLength(2);
		expect(found[0]).toStartWith('Alpha');
		expect(found[0]).toContain('First.');
		expect(found[1]).toStartWith('Beta');
		expect(found[1]).toContain('Second.');
	};

	test('stories without bullets, on consecutive lines', () => two(`${A} — First.\n${B} — Second.`));
	test('stories without bullets, after a bullet', () => two(`- ${A} — First.\n\n${B} — Second.`));
	test('numbered stories', () => two(`1. ${A} — First.\n2. ${B} — Second.`));
	test('plus bullets', () => two(`+ ${A} — First.\n+ ${B} — Second.`));
	test('description on its own dash line', () => two(`${A}\n— First.\n\n${B}\n— Second.`));
	test('description in its own paragraph', () => two(`${A}\n\nFirst.\n\n${B}\n\nSecond.`));
	test('stories as sub-headings', () =>
		two(`### [Alpha](https://a.com)\nFirst.\n\n### **[Beta](https://b.com)**\n\nSecond.`));
	test('sub-headings with bulleted points', () =>
		two(`### [Alpha](https://a.com)\n- First.\n- More.\n\n### [Beta](https://b.com)\n- Second.`));
	test('nested bullets stay with their story', () =>
		two(`- ${A} — Intro.\n  - **Impact:** First.\n  - **Fix**: upgrade.\n- ${B} — Second.`));
	test('two stories run together on a line', () => two(`- ${A} — First. ${B} — Second.`));

	test('a link inside a sentence does not start a story', () => {
		expect(cards(`## N\n- ${A} — See also a new ${B} offering SDKs.`)).toHaveLength(1);
		expect(cards(`## N\n- ${A} · ${B} (68 pts) — Both.`)).toHaveLength(1);
	});
	test('prose, plain bullets, group headings and the summary are left alone', () => {
		const md = 'Summary with **bold**.\n\n## News\n\nJust prose.\n\nMore prose.\n\n### Group\n- One\n- Two';
		expect(normalizeStories(md)).toBe(md);
	});
	test('is stable when run again', () => {
		const once = normalizeStories(`## N\n${A}\n— First.\n1. ${B} — Second.\n\n## M\n- x`);
		expect(normalizeStories(once)).toBe(once);
	});
});

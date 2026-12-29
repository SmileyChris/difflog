import { describe, expect, test } from 'bun:test';
import { parseDiff } from './parser';
import { renderMarkdown } from './render';
import { plain, webUrl } from './ui';

const ESC = '\x1b';

describe('text from elsewhere', () => {
	test('loses control characters, but keeps tabs, new lines and emoji', () => {
		expect(plain(`a${ESC}]52;c;ZXZpbA==\x07b\x9b2Jc\r`)).toBe('a]52;c;ZXZpbA==b2Jc');
		expect(plain('one\n\ttwo 🔓 é 日本')).toBe('one\n\ttwo 🔓 é 日本');
		expect(plain('safe\u202egnp.exe')).toBe('safegnp.exe');
	});

	test("can't send escape sequences through a diff", () => {
		const evil = `## ${ESC}[2JNews\n- **x** [link${ESC}]0;t\x07](https://a.dev/${ESC}[31m) text`;
		expect(renderMarkdown(evil)).not.toContain(`${ESC}[2J`);
		expect(renderMarkdown(evil)).not.toContain(`${ESC}]0;`);
		expect(renderMarkdown(evil)).not.toContain(`${ESC}[31m`);
		expect(JSON.stringify(parseDiff(evil))).not.toContain('\\u001b');
	});

	test('only opens web pages', () => {
		expect(webUrl('https://a.dev/x?y=1&z=2')).toBe('https://a.dev/x?y=1&z=2');
		for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'vscode://x', '--help', '']) {
			expect(webUrl(url)).toBeNull();
		}
	});
});

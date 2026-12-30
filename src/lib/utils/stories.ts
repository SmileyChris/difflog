/**
 * Models vary in how they lay out stories: no bullets, numbers, sub-headings, a description on
 * its own line, nested bullets. Every story becomes one "- " line, which is what the cards, stars
 * and CLI split on.
 *
 * Run this once, on new diffs. Stars and TLDRs point at a story by its position, so changing how
 * a saved diff splits would move them.
 */

const LINK = String.raw`\[(?:[^\[\]]|\[[^\]]*\])+\]\([^)\s]+\)`;
const LINKED_HEADLINE = String.raw`(?:\*\*${LINK}\*\*|\[\*\*[^\]]+\*\*\]\([^)\s]+\))`;

const linkedHeadlineRe = new RegExp(`^${LINKED_HEADLINE}`);
/** Bold text that isn't a label such as "**Impact:** ..." */
const boldHeadlineRe = /^\*\*(?!\[)[^*]*[^*:]\*\*(?!:)/;
const markerRe = /^(\s*)(?:[-*+\u2022\u2043\u2014\u2013]|\d+[.)])\s+(.*)$/;
const dashRe = /^\s*[\u2014\u2013]\s/;
const ruleRe = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
/** A headline straight after the end of a sentence, followed by its score or description. */
const runOnRe = new RegExp(
	String.raw`(?<!^\s*\d+)([.!?])\s+(?:[-*\u2022\u2014\u2013]\s+)?(?=${LINKED_HEADLINE}\s*(?:\(\d|[\u2014\u2013]\s))`,
	'g'
);

const isHeadline = (text: string) => linkedHeadlineRe.test(text) || boldHeadlineRe.test(text);

export function normalizeStories(markdown: string): string {
	const lines = markdown.split('\n').flatMap((line) => line.replace(runOnRe, '$1\n').split('\n'));
	const out: string[] = [];
	let inSection = false;
	/** The story being written is the last line of `out` */
	let open = false;
	/** That story is only a heading so far */
	let bare = false;
	let baseIndent = 0;

	const start = (text: string) => {
		out.push(`- ${text}`);
		open = true;
		bare = false;
	};
	const append = (text: string) => {
		out[out.length - 1] += (bare && !/^[\u2014\u2013(]/.test(text) ? ' — ' : ' ') + text;
		bare = false;
	};

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const text = line.trim();

		if (/^#{1,2}\s/.test(text)) {
			inSection = text.startsWith('## ');
			open = false;
			out.push(line);
			continue;
		}
		if (!inSection || text === '' || ruleRe.test(line)) {
			if (ruleRe.test(line)) open = false;
			// Blank lines inside a story would be dropped by the join, so only keep the others
			if (text !== '' || !open) out.push(line);
			continue;
		}

		const heading = text.match(/^#{3,6}\s+(.+)$/)?.[1];
		if (heading) {
			const next = lines.slice(i + 1).find((l) => l.trim() !== '')?.trim() ?? '';
			const isStory = heading.includes('](') || !(next === '' || next.startsWith('#') || markerRe.test(next) || isHeadline(next));
			if (isStory) {
				start(/\*\*/.test(heading) ? heading : `**${heading}**`);
				bare = true;
				baseIndent = -1; // bullets under it are its points
			} else {
				open = false;
				out.push(line);
			}
			continue;
		}

		const marker = line.match(markerRe);
		const body = marker ? marker[2] : text;
		const indent = marker ? marker[1].length : 0;

		if (linkedHeadlineRe.test(body) || (isHeadline(body) && !(open && marker && indent > baseIndent))) {
			start(body);
			if (marker) baseIndent = indent;
		} else if (open && marker && dashRe.test(line)) {
			append(`— ${body}`); // "— description" on its own line
		} else if (open && (!marker || indent > baseIndent)) {
			append(body);
		} else if (marker) {
			start(body);
			baseIndent = indent;
		} else {
			out.push(line);
		}
	}

	// Leave a blank line before each heading again
	return out.join('\n').replace(/([^\n])\n(#{1,3} )/g, '$1\n\n$2');
}

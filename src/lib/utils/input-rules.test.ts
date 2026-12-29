import { describe, expect, test } from 'bun:test';
import { parseDepth } from './constants';
import { MIN_PASSWORD_LENGTH, checkNewPassword } from './password';
import { formatShareCode, isShareCode, parseProfileId } from './share-code';

test('a new password has to be long and varied enough', () => {
	expect(checkNewPassword('short')).toContain(String(MIN_PASSWORD_LENGTH));
	expect(checkNewPassword('aaaaaaaaaaaaaa')).toBe('Password is too repetitive');
	expect(checkNewPassword('correct horse battery')).toBeNull();
});

test('a depth saved by an older CLI still works', () => {
	expect(parseDepth('detailed')).toBe('deep');
	expect(parseDepth('quick')).toBe('quick');
	expect(parseDepth(undefined)).toBe('standard');
	expect(parseDepth('nonsense')).toBe('standard');
});

describe('importing a profile', () => {
	const dashed = '0eff31b1-c28d-4225-81ec-b4599485e5ad';

	test('accepts IDs with dashes, and without them from older CLIs', () => {
		expect(parseProfileId(` ${dashed.toUpperCase()} `)).toBe(dashed);
		expect(parseProfileId(dashed.replaceAll('-', ''))).toBe(dashed.replaceAll('-', ''));
		expect(parseProfileId(dashed.replace('-', ''))).toBeNull();
		expect(parseProfileId(`${dashed}0`)).toBeNull();
		expect(parseProfileId('')).toBeNull();
	});

	test('tells share codes from IDs', () => {
		expect(isShareCode(formatShareCode('ABCDEFGH'))).toBe(true);
		expect(isShareCode(dashed)).toBe(false);
	});
});

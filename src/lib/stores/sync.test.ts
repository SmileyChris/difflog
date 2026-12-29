import { beforeEach, describe, expect, test, spyOn } from 'bun:test';
import { createServer } from '../../test/server';
import { createDevice, type Device } from '../../test/device';

const PASSWORD = 'correct horse battery';
let server: ReturnType<typeof createServer>;
let laptop: Device;
let phone: Device;
let id: string;

const newProfile = (device: Device, name = 'Test', apiKeys: Record<string, string> = { anthropic: 'sk-ant' }) =>
	device.createProfile({ name, apiKeys, languages: ['Rust'], frameworks: [], tools: [], topics: [], depth: 'standard', customFocus: '' });
const diff = (id: string, day = 1) => ({ id, title: id, content: `# ${id}`, generated_at: new Date(Date.UTC(2026, 0, day)).toISOString() });
const ids = (device: Device) => device.getHistory().map((d) => d.id).sort();
const starIds = (device: Device) => device.getStars().map((s) => `${s.diff_id}:${s.p_index}`).sort();
const sync = (device: Device) => device.syncContent(PASSWORD);
const uploads = () => server.log.filter((r) => r.path.endsWith('/sync'));

/** Run `action` once, while the next request to `path` is on its way. */
function during(path: string, action: () => unknown) {
	server.hooks.before = async (p) => {
		if (!p.endsWith(path)) return;
		server.hooks.before = undefined;
		await action();
	};
}

beforeEach(async () => {
	spyOn(console, 'error').mockImplementation(() => {});
	server = createServer();
	laptop = await createDevice(server);
	phone = await createDevice(server);
	id = newProfile(laptop);
	laptop.addDiff(diff('d1', 1));
	laptop.addDiff(diff('d2', 2));
	laptop.toggleStar('d1', 0);
	laptop.addTldr('d1', 3, { summary: 'short', url: 'https://example.com' });
	await laptop.shareProfile(PASSWORD);
	await phone.importProfile(id, PASSWORD);
	server.log.length = 0;
});

describe('two devices', () => {
	test('sharing uploads everything and importing gets it all', () => {
		expect(ids(phone)).toEqual(['d1', 'd2']);
		expect(starIds(phone)).toEqual(['d1:0']);
		expect(phone.getTldrsAsArray()).toHaveLength(1);
		expect(laptop.hasPendingChanges()).toBe(false);
		expect(laptop.getProfile()?.syncedAt).toBeString();
	});

	test('a change uploads only what changed', async () => {
		laptop.toggleStar('d2', 1);
		await sync(laptop);
		expect(uploads()).toHaveLength(1);
		const { diffs, stars, tldrs } = uploads()[0].body;
		expect([diffs, stars, tldrs].map((x) => x?.length ?? 0)).toEqual([0, 1, 0]);
		await sync(phone);
		expect(starIds(phone)).toEqual(['d1:0', 'd2:1']);
	});

	test('nothing to do means nothing is fetched or uploaded', async () => {
		await sync(phone);
		await phone.checkSyncStatus();
		expect(phone.syncStatus.value?.needsSync).toBe(false);
		expect(uploads()).toHaveLength(0);
	});

	test('a deleted diff stays deleted when another device changed something else', async () => {
		phone.addDiff(diff('d3', 3));
		await sync(phone);
		laptop.deleteDiff('d1');
		await sync(laptop);
		await sync(phone);
		for (const device of [laptop, phone]) {
			expect(ids(device)).toEqual(['d2', 'd3']);
			expect(starIds(device)).toEqual([]);
			expect(device.getTldrsAsArray()).toEqual([]);
		}
	});

	test('two devices uploading at once both keep their changes', async () => {
		phone.addDiff(diff('from-phone', 3));
		laptop.addDiff(diff('from-laptop', 4));
		// The phone gets in between the laptop's download and upload
		during('/sync', () => sync(phone));
		await sync(laptop);
		await sync(phone);
		expect(uploads().map((r) => r.status)).toContain(409);
		expect(ids(laptop)).toEqual(['d1', 'd2', 'from-laptop', 'from-phone']);
		expect(ids(phone)).toEqual(ids(laptop));
	});

	test('removing a key or changing a model reaches the other device', async () => {
		laptop.updateProfile({ apiKeys: { anthropic: 'sk-ant', serper: 'sk-serper' } });
		await sync(laptop);
		await sync(phone);
		expect(phone.getProfile()?.apiKeys?.serper).toBe('sk-serper');

		phone.updateProfile({ apiKeys: { anthropic: 'sk-ant' } });
		await sync(phone);
		await sync(laptop);
		expect(laptop.getProfile()?.apiKeys?.serper).toBeUndefined();

		laptop.updateProfile({ modelSelections: { search: null, curation: null, synthesis: 'some-model' } });
		await sync(laptop);
		await sync(phone);
		expect(phone.getProfile()?.modelSelections?.synthesis).toBe('some-model');
	});

	test('an unreadable server row is replaced by the local copy, not the other way round', async () => {
		server.sqlite.exec("UPDATE diffs SET encrypted_data = 'garbage' WHERE id = 'd1'");
		phone.toggleStar('d2', 0);
		phone.shareDiff('d2'); // changes the diffs hash, so the laptop downloads diffs again
		await sync(phone);
		await sync(laptop);
		expect(ids(laptop)).toEqual(['d1', 'd2']);
		const row = server.sqlite.query("SELECT encrypted_data FROM diffs WHERE id = 'd1'").get() as any;
		expect(row.encrypted_data).not.toBe('garbage');
	});
});

describe('changes made while a sync is running', () => {
	for (const path of ['/content', '/sync']) {
		test(`are kept and uploaded next time (${path})`, async () => {
			laptop.addDiff(diff('d3', 3));
			during(path, () => {
				laptop.addDiff(diff('d4', 4));
				laptop.deleteDiff('d2');
				laptop.removeStar('d1', 0);
			});
			await sync(laptop);
			expect(ids(laptop)).toEqual(['d1', 'd3', 'd4']);
			await sync(laptop);
			await sync(phone);
			expect(ids(phone)).toEqual(['d1', 'd3', 'd4']);
			expect(starIds(phone)).toEqual([]);
			expect(laptop.hasPendingChanges()).toBe(false);
		});

		test(`an item changed again is uploaded again (${path})`, async () => {
			laptop.shareDiff('d1');
			during(path, () => laptop.unshareDiff('d1'));
			await sync(laptop);
			await sync(laptop);
			const row = server.sqlite.query("SELECT encrypted_data FROM diffs WHERE id = 'd1'").get() as any;
			expect(row.encrypted_data.startsWith('{')).toBe(false);
		});

		test(`switching profile doesn't mix the two up (${path})`, async () => {
			const other = newProfile(laptop, 'Other');
			laptop.addDiff(diff('other-1', 5));
			laptop.switchProfileWithSync(id);
			phone.addDiff(diff('d3', 3));
			await sync(phone);
			laptop.addDiff(diff('d4', 4));

			during(path, () => laptop.switchProfileWithSync(other));
			await sync(laptop);
			expect(laptop.activeProfileId.value).toBe(other);
			expect(ids(laptop)).toEqual(['other-1']);
			expect(laptop.getProfile()?.syncedAt).toBeUndefined();
			expect(laptop.getCachedPassword()).toBeNull();
			expect(laptop.histories.value[id].map((d) => d.id).sort()).toEqual(['d1', 'd2', 'd3', 'd4']);
		});

		test(`deleting the profile doesn't bring it back (${path})`, async () => {
			laptop.addDiff(diff('d3', 3));
			during(path, () => laptop.deleteProfileWithSync(id));
			await sync(laptop).catch(() => {});
			expect(laptop.profiles.value).toEqual({});
			expect(laptop.histories.value[id]).toBeUndefined();
			expect(laptop.pendingSync.value[id]).toBeUndefined();
		});
	}
});

describe('changing the password', () => {
	const NEW = 'a different password';

	test('keeps everything on the server, including what this device has not seen', async () => {
		laptop.shareDiff('d2');
		await sync(laptop);
		phone.addDiff(diff('unseen', 3));
		await sync(phone);

		await laptop.updatePasswordSync(PASSWORD, NEW);
		const tablet = await createDevice(server);
		await tablet.importProfile(id, NEW);
		expect(ids(tablet)).toEqual(['d1', 'd2', 'unseen']);
		expect(starIds(tablet)).toEqual(['d1:0']);
		expect(tablet.getTldrsAsArray()).toHaveLength(1);
		expect(tablet.getHistory().find((d) => d.id === 'd2')?.isPublic).toBe(true);
	});

	test('keeps changes that were waiting to upload', async () => {
		laptop.toggleStar('d2', 4);
		await laptop.updatePasswordSync(PASSWORD, NEW);
		await laptop.syncContent(NEW);
		await phone.syncContent(NEW);
		expect(starIds(phone)).toEqual(['d1:0', 'd2:4']);
	});

	test('starts over if another device uploads meanwhile', async () => {
		phone.addDiff(diff('late', 3));
		during('/password', () => sync(phone));
		await laptop.updatePasswordSync(PASSWORD, NEW);
		await laptop.syncContent(NEW);
		expect(ids(laptop)).toEqual(['d1', 'd2', 'late']);
	});

	test('a wrong current password changes nothing', async () => {
		await expect(laptop.updatePasswordSync('wrong', NEW)).rejects.toThrow();
		await sync(phone);
		expect(ids(phone)).toEqual(['d1', 'd2']);
	});

	test('an updated password replaces the remembered one, and the old one stops working', async () => {
		laptop.rememberPassword(PASSWORD);
		phone.rememberPassword(PASSWORD);
		await laptop.updatePasswordSync(PASSWORD, NEW);
		laptop.setCachedPassword(null);
		expect(laptop.getCachedPassword()).toBe(NEW);
		await phone.autoSync();
		expect(phone.syncError.value).toBe('Invalid password');
		expect(phone.getCachedPassword()).toBeNull();
		expect(ids(phone)).toEqual(['d1', 'd2']);
	});
});

test('old diffs age out everywhere, except starred ones', async () => {
	for (let i = 0; i < 52; i++) laptop.addDiff(diff(`n${i}`, i + 3));
	expect(laptop.getHistory()).toHaveLength(51); // the newest 50, and d1
	await sync(laptop);
	await sync(phone);
	expect(ids(phone)).toEqual(ids(laptop));
	expect(ids(phone)).toContain('d1');
	expect(ids(phone)).not.toContain('d2');
});

test('a profile without an Anthropic key can be shared and imported', async () => {
	const openai = newProfile(laptop, 'OpenAI', { openai: 'sk-openai' });
	laptop.addDiff(diff('o1'));
	await laptop.shareProfile(PASSWORD);
	await phone.importProfile(openai, PASSWORD);
	expect(phone.getProfile()?.apiKeys?.openai).toBe('sk-openai');
	expect(ids(phone)).toEqual(['o1']);
});

test('two tabs see each other\'s changes instead of undoing them', async () => {
	const tab = await createDevice(server, laptop);
	laptop.toggleStar('d2', 7);
	tab.toggleStar('d2', 8);
	expect(starIds(laptop)).toEqual(['d1:0', 'd2:7', 'd2:8']);
	await sync(laptop);
	expect(tab.hasPendingChanges()).toBe(false);
	await sync(phone);
	expect(starIds(phone)).toEqual(['d1:0', 'd2:7', 'd2:8']);
});

test('the password is never sent in a URL', async () => {
	await phone.removeFromServer(PASSWORD);
	expect(server.log.filter((r) => r.search.includes('password'))).toEqual([]);
	expect(phone.getProfile()?.syncedAt).toBeNull();
	await laptop.checkSyncStatus();
	expect(laptop.getProfile()?.syncedAt).toBeNull();
	expect(ids(laptop)).toEqual(['d1', 'd2']);
});

import { getSession, saveSession, getProfile, getDiffs, getStars, getApiKeys, getConfiguredKeys, getSyncMeta, saveSyncMeta, getPendingChanges, savePendingChanges, clearPendingChanges, trackDiffModified, trackStarModified } from '../config';
import type { Session } from '../config';
import { API, canSync, getSyncProfile, sync } from '../sync';
import { createEmptyPending, deleteProfileFromServer, hasPendingChanges, shareProfile, starId, updatePassword, type Profile as SyncProfile } from '../../lib/utils/sync';
import { formatAiConfig } from './config/index';
import { checkNewPassword } from '../../lib/utils/password';
import { parseDepth } from '../../lib/utils/constants';
import { PROVIDER_LABELS } from '../../lib/utils/providers';
import { timeAgo } from '../time';
import { RESET, DIM, BOLD, GREEN, RED, BRIGHT_YELLOW, BIN, showHelp, prompt } from '../ui';

async function showInfo(session: Session, verbose = false): Promise<void> {
	const profile = getProfile();
	if (!profile) {
		process.stderr.write(`No profile data found. Run: ${BIN} config\n`);
		process.exit(1);
	}

	const diffs = getDiffs();
	const shared = canSync();
	const syncMeta = getSyncMeta();

	process.stdout.write(`\n${BOLD}${GREEN}Profile${RESET}\n\n`);
	process.stdout.write(`  ${DIM}Name:${RESET}   ${profile.name}\n`);
	process.stdout.write(`  ${DIM}ID:${RESET}     ${session.profileId.slice(0, 8)}...\n`);
	process.stdout.write(`  ${DIM}Diffs:${RESET}  ${diffs.length}\n`);
	process.stdout.write(`  ${DIM}Depth:${RESET}  ${parseDepth(profile.depth)}\n`);

	const configuredKeys = await getConfiguredKeys();
	if (configuredKeys.size > 0) {
		const keyNames = Array.from(configuredKeys).map(k => PROVIDER_LABELS[k] || k).join(', ');
		process.stdout.write(`  ${DIM}Keys:${RESET}   ${GREEN}${keyNames}${RESET}\n`);
	} else {
		process.stdout.write(`  ${DIM}Keys:${RESET}   ${BRIGHT_YELLOW}none${RESET}\n`);
	}
	process.stdout.write(`  ${DIM}Steps:${RESET}  ${formatAiConfig(profile.providerSelections)}\n`);

	if (shared) {
		let syncLine = `${GREEN}Shared${RESET}`;
		if (syncMeta.lastSyncedAt) {
			const ago = timeAgo(syncMeta.lastSyncedAt);
			syncLine += ` ${DIM}(last synced ${ago})${RESET}`;
		}
		process.stdout.write(`  ${DIM}Sync:${RESET}   ${syncLine}\n`);
	} else {
		process.stdout.write(`  ${DIM}Sync:${RESET}   ${BRIGHT_YELLOW}Local-only${RESET}\n`);
	}

	if (verbose && shared) {
		const pending = getPendingChanges();
		const pendingItems: string[] = [];
		if (pending.modifiedDiffs.length) pendingItems.push(`${pending.modifiedDiffs.length} modified diffs`);
		if (pending.deletedDiffs.length) pendingItems.push(`${pending.deletedDiffs.length} deleted diffs`);
		if (pending.modifiedStars.length) pendingItems.push(`${pending.modifiedStars.length} new stars`);
		if (pending.deletedStars.length) pendingItems.push(`${pending.deletedStars.length} removed stars`);
		if (pending.profileModified) pendingItems.push('profile');
		if (pending.keysModified) pendingItems.push('keys');

		process.stdout.write(`\n  ${BOLD}Sync details${RESET}\n`);
		process.stdout.write(`  ${DIM}Pending:${RESET}    ${pendingItems.length ? pendingItems.join(', ') : `${GREEN}none${RESET}`}\n`);

		if (syncMeta.diffsHash) {
			process.stdout.write(`  ${DIM}Diffs hash:${RESET} ${syncMeta.diffsHash.slice(0, 12)}...\n`);
		}
		if (syncMeta.keysHash) {
			process.stdout.write(`  ${DIM}Keys hash:${RESET}  ${syncMeta.keysHash.slice(0, 12)}...\n`);
		}

		process.stdout.write(`  ${DIM}Local:${RESET}      ${hasPendingChanges(pending) ? `${BRIGHT_YELLOW}changed${RESET}` : `${GREEN}in sync${RESET}`}\n`);
	}

	process.stdout.write('\n');
}

function requireGoodPassword(password: string): void {
	const problem = checkNewPassword(password);
	if (!problem) return;
	process.stderr.write(`${problem}\n`);
	process.exit(1);
}

async function shareCommand(session: Session): Promise<void> {
	if (canSync()) {
		process.stderr.write('Profile is already shared.\n');
		process.stderr.write(`Use \`${BIN} profile password\` to change your sync password.\n`);
		process.stderr.write(`Use \`${BIN} profile unshare\` to remove from server.\n`);
		process.exit(1);
	}

	const profile = getProfile();
	if (!profile) {
		process.stderr.write(`No profile data found. Run: ${BIN} config\n`);
		process.exit(1);
	}

	const apiKeys = await getApiKeys();
	if (Object.keys(apiKeys).length === 0) {
		process.stderr.write(`No API keys configured. Run: ${BIN} config ai key add <provider> <key>\n`);
		process.exit(1);
	}

	// Prompt for password
	const password = await prompt('  Enter a sync password: ', true);
	requireGoodPassword(password);

	const confirm = await prompt('  Confirm password: ', true);
	if (password !== confirm) {
		process.stderr.write('Passwords do not match.\n');
		process.exit(1);
	}

	process.stderr.write('\n  Sharing profile...\n');

	const { passwordSalt, salt, keysHash } = await shareProfile(
		session.profileId, { ...profile, apiKeys } as SyncProfile, password, API
	);

	// Update session with sync credentials
	const shared = { profileId: session.profileId, password, passwordSalt, salt };
	saveSession(shared);
	saveSyncMeta({ keysHash });

	// Everything here is new to the server
	savePendingChanges({
		...createEmptyPending(),
		modifiedDiffs: getDiffs().map(d => d.id),
		modifiedStars: getStars().map(s => starId(s))
	});
	try {
		await sync(shared);
	} catch (e) {
		process.stderr.write(`  ${BRIGHT_YELLOW}!${RESET} Diffs not uploaded yet: ${e instanceof Error ? e.message : String(e)}\n`);
	}

	process.stderr.write(`\n  ${GREEN}✓${RESET} Profile shared to difflog.dev\n`);
	process.stderr.write(`  ${DIM}You can now sync with \`${BIN} login\` on other machines.${RESET}\n\n`);
}

async function passwordCommand(session: Session): Promise<void> {
	if (!canSync()) {
		process.stderr.write(`Profile is not shared. Run \`${BIN} profile share\` first.\n`);
		process.exit(1);
	}

	const profile = getProfile();
	if (!profile) {
		process.stderr.write('No profile data found.\n');
		process.exit(1);
	}

	// Verify current password
	const currentPassword = await prompt('  Current password: ', true);
	if (currentPassword !== session.password) {
		process.stderr.write('Incorrect password.\n');
		process.exit(1);
	}

	// Prompt for new password
	const newPassword = await prompt('  New password: ', true);
	requireGoodPassword(newPassword);

	const confirm = await prompt('  Confirm new password: ', true);
	if (newPassword !== confirm) {
		process.stderr.write('Passwords do not match.\n');
		process.exit(1);
	}

	process.stderr.write('\n  Updating password...\n');

	const { passwordSalt, salt, failed } = await updatePassword(
		session.profileId, (await getSyncProfile(session))!, session.password, newPassword, API
	);
	saveSession({ profileId: session.profileId, password: newPassword, passwordSalt, salt });

	// Rows the server had but nobody could read are gone now. Send any copies we have.
	for (const diff of getDiffs()) if (failed.diffs.includes(diff.id)) trackDiffModified(diff.id);
	for (const star of getStars()) if (failed.stars.includes(starId(star))) trackStarModified(starId(star));

	process.stderr.write(`\n  ${GREEN}✓${RESET} Password updated\n`);
	process.stderr.write(`  ${DIM}Use the new password when logging in on other machines.${RESET}\n\n`);
}

async function unshareCommand(session: Session): Promise<void> {
	if (!canSync()) {
		process.stderr.write('Profile is not shared.\n');
		process.exit(1);
	}

	// Confirm destructive action
	const answer = await prompt(`  ${RED}Delete profile from server?${RESET} This cannot be undone. [y/N] `);
	if (answer.toLowerCase() !== 'y') {
		process.stderr.write('Cancelled.\n');
		return;
	}

	process.stderr.write('\n  Removing from server...\n');

	await deleteProfileFromServer(session.profileId, session.password, session.passwordSalt, API);

	// Revert session to local-only
	saveSession({
		profileId: session.profileId,
		password: '',
		passwordSalt: '',
		salt: ''
	});

	// Clear sync artifacts
	clearPendingChanges();
	saveSyncMeta({});

	process.stderr.write(`\n  ${GREEN}✓${RESET} Profile removed from server\n`);
	process.stderr.write(`  ${DIM}Your local profile and diffs are still here.${RESET}\n`);
	process.stderr.write(`  ${DIM}Run \`${BIN} profile share\` to re-share.${RESET}\n\n`);
}

export async function profileCommand(args: string[]): Promise<void> {
	showHelp(args, `Show profile info and manage cloud sync

Usage: ${BIN} profile [command] [flags]

Commands:
  ${BIN} profile              Show profile info and sync status
  ${BIN} profile share        Share profile to difflog.dev (enables sync)
  ${BIN} profile password     Change sync password
  ${BIN} profile unshare      Remove profile from server (revert to local-only)

Flags:
  --sync                      Sync before showing profile info
  --verbose                   Show sync diagnostics (hashes, pending changes)
`);

	const session = getSession();
	if (!session) {
		process.stderr.write(`No profile found. Run: ${BIN} config\n`);
		process.exit(1);
	}

	const wantsSync = args.includes('--sync');
	const verbose = args.includes('--verbose');
	const command = args.find(a => !a.startsWith('-'));

	if (wantsSync && canSync()) {
		try {
			const result = await sync(session);
			if (verbose) {
				const parts: string[] = [];
				if (result.downloaded) parts.push(`${result.downloaded} downloaded`);
				if (result.uploaded) parts.push(`${result.uploaded} uploaded`);
				if (result.profileUpdated) parts.push('profile updated');
				if (parts.length) {
					process.stderr.write(`  ${GREEN}✓${RESET} Synced: ${parts.join(', ')}\n`);
				} else {
					process.stderr.write(`  ${GREEN}✓${RESET} Synced: ${DIM}no changes${RESET}\n`);
				}
			}
		} catch (e) {
			if (verbose) {
				process.stderr.write(`  ${RED}✗${RESET} Sync failed: ${e instanceof Error ? e.message : String(e)}\n`);
			}
		}
	}

	switch (command) {
		case undefined:
			return showInfo(session, verbose);
		case 'share':
			return shareCommand(session);
		case 'password':
			return passwordCommand(session);
		case 'unshare':
			return unshareCommand(session);
		default:
			process.stderr.write(`Unknown subcommand: ${args[0]}\n`);
			process.stderr.write(`Usage: ${BIN} profile [share|password|unshare]\n`);
			process.exit(1);
	}
}

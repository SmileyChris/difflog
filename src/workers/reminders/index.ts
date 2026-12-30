/** Runs every 15 minutes and sends the reminders that are due. */
import { nextReminder, VAPID_PUBLIC_KEY, type ReminderKind } from '../../lib/utils/reminders';
import { sendPush, type PushTarget } from './web-push';

export interface Env {
	DB: D1Database;
	VAPID_PRIVATE_KEY?: string;
}

interface DueRow extends PushTarget {
	last_diff_at: number;
	utc_offset: number;
	kind: ReminderKind;
	due_at: number;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Workers allow 50 outgoing requests per run. The rest go out in the next one. */
const BATCH = 40;
/** Later than this, a reminder is no longer worth sending: it could arrive at night */
const TOO_LATE = 2 * HOUR;
/** Forget devices that haven't opened the app for this long. Opening it signs them up again. */
const FORGET_AFTER = 180 * DAY;

const MESSAGES: Record<ReminderKind, { title: string; body: string }> = {
	day1: { title: 'Time for your next diff', body: "See what's changed since yesterday." },
	day2: { title: 'Two days of news waiting', body: 'Generate a diff to catch up.' },
	last: { title: 'Last chance to catch everything', body: "It's been almost a week. After that, the oldest news drops out." }
};

export async function sendDueReminders(env: Env, now = Date.now()): Promise<void> {
	if (!env.VAPID_PRIVATE_KEY) throw new Error('VAPID_PRIVATE_KEY is not set');
	const { DB } = env;
	const keys = { publicKey: VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY };

	const { results: due } = await DB.prepare('SELECT * FROM reminders WHERE due_at <= ? ORDER BY due_at LIMIT ?')
		.bind(now, BATCH)
		.all<DueRow>();

	const cleanup = DB.prepare('DELETE FROM reminders WHERE updated_at < ?').bind(now - FORGET_AFTER);
	// Move on before sending, so that a crash can lose a reminder but never repeat it forever.
	// Matching due_at leaves alone any row that a new diff has just rescheduled.
	await DB.batch([cleanup, ...due.map((row) => {
		const next = nextReminder(row.last_diff_at, row.utc_offset, now);
		return DB.prepare('UPDATE reminders SET kind = ?, due_at = ? WHERE endpoint = ? AND due_at = ?')
			.bind(next?.kind ?? null, next?.at ?? null, row.endpoint, row.due_at);
	})]);

	const followUps = await Promise.all(due.map(async (row) => {
		if (now - row.due_at > TOO_LATE) return null;
		let status = 0;
		try {
			const response = await sendPush(row, JSON.stringify(MESSAGES[row.kind]), keys, {
				subject: 'https://difflog.dev', ttlSeconds: 6 * 3600
			});
			status = response.status;
			if (response.ok) return null;
		} catch (error) {
			console.warn('Push failed:', error instanceof Error ? error.message : error);
		}

		// Uninstalled, or notifications turned off
		if (status === 404 || status === 410) {
			return DB.prepare('DELETE FROM reminders WHERE endpoint = ?').bind(row.endpoint);
		}
		console.warn(`${new URL(row.endpoint).host} answered ${status}`);
		// Try again next time, unless a new diff has rescheduled it
		if (status === 0 || status === 429 || status >= 500) {
			return DB.prepare('UPDATE reminders SET kind = ?, due_at = ? WHERE endpoint = ? AND last_diff_at = ?')
				.bind(row.kind, row.due_at, row.endpoint, row.last_diff_at);
		}
		return null;
	}));
	const statements = followUps.filter((s) => s !== null);
	if (statements.length > 0) await DB.batch(statements);
}

export default {
	async scheduled(_event: ScheduledController, env: Env): Promise<void> {
		await sendDueReminders(env);
	}
};

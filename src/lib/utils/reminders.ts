/**
 * When to remind someone to generate their next diff: the next day, the day after,
 * and shortly before the news since their last diff starts dropping out of the feeds.
 * Shared by the app, the API and the worker that sends the reminders.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Feeds go back this far, so a diff made later than this misses something */
const FEED_WINDOW = 7 * DAY;

/** Local minutes of the day between which reminders are sent */
const MORNING = 8 * 60;
const EVENING = 21 * 60;

export type ReminderKind = 'day1' | 'day2' | 'last';

export interface Reminder {
	kind: ReminderKind;
	/** Unix milliseconds */
	at: number;
}

/** The public half of the key that signs our push messages. The worker has the other half. */
export const VAPID_PUBLIC_KEY = 'BJDXBs0DbcRvM5iYFelsLMiEmF1f3uQwamCM9Bdi_x05WU3h6qkgEOXWroOLg2vC-kcUDrRoB19hG4VdF7jWsSg';

function minuteOfDay(time: number, utcOffset: number): number {
	const local = time + utcOffset * MINUTE;
	return Math.floor((((local % DAY) + DAY) % DAY) / MINUTE);
}

/** Move a time that falls at night to the nearest end of the day it belongs to. */
function daytime(time: number, utcOffset: number): number {
	const minute = minuteOfDay(time, utcOffset);
	if (minute < MORNING) return time + (MORNING - minute) * MINUTE;
	if (minute > EVENING) return time - (minute - EVENING) * MINUTE;
	return time;
}

/** All reminders after a diff, in order. */
export function reminderSchedule(lastDiffAt: number, utcOffset: number): Reminder[] {
	const deadline = lastDiffAt + FEED_WINDOW;
	let last = daytime(deadline - 4 * HOUR, utcOffset);
	// Waiting for the morning would be too late, so send it the evening before
	if (last > deadline - HOUR) {
		last = deadline - 4 * HOUR;
		last -= (minuteOfDay(last, utcOffset) + (24 * 60 - EVENING)) * MINUTE;
	}
	return [
		{ kind: 'day1', at: daytime(lastDiffAt + DAY, utcOffset) },
		{ kind: 'day2', at: daytime(lastDiffAt + 2 * DAY, utcOffset) },
		{ kind: 'last', at: last }
	];
}

/** The first reminder still to come, or null when they have all passed. */
export function nextReminder(lastDiffAt: number | null, utcOffset: number, now: number): Reminder | null {
	if (lastDiffAt === null) return null;
	return reminderSchedule(lastDiffAt, utcOffset).find(({ at }) => at > now) ?? null;
}

import { expect, test } from 'bun:test';
import { nextReminder, reminderSchedule } from './reminders';

const HOUR = 3_600_000, DAY = 24 * HOUR;
const show = (last: string, offset: number) => reminderSchedule(Date.parse(last), offset)
	.map(({ at }) => new Date(at + offset * 60_000).toISOString().slice(5, 16)); // local time

test('reminders come the next day, the day after, and before the week is up', () => {
	expect(show('2026-03-02T14:00:00Z', 0)).toEqual(['03-03T14:00', '03-04T14:00', '03-09T10:00']);
	// 14:00 in Auckland
	expect(show('2026-03-02T01:00:00Z', 780)).toEqual(['03-03T14:00', '03-04T14:00', '03-09T10:00']);
	expect(show('2026-03-02T23:30:00Z', 0)).toEqual(['03-03T21:00', '03-04T21:00', '03-09T19:30']);
	expect(show('2026-03-02T08:30:00Z', 0)).toEqual(['03-03T08:30', '03-04T08:30', '03-08T21:00']);
});

test('whatever the hour and time zone: never at night, in order, and the last one in time', () => {
	for (const offset of [-660, -210, 0, 345, 840]) {
		for (let minute = 0; minute < 1440; minute += 7) {
			const last = Date.parse('2026-03-02T00:00:00Z') + minute * 60_000;
			const times = reminderSchedule(last, offset).map((r) => r.at);
			for (const at of times) {
				const local = new Date(at + offset * 60_000);
				const m = local.getUTCHours() * 60 + local.getUTCMinutes();
				expect(m >= 480 && m <= 1260).toBe(true);
			}
			expect(last + 12 * HOUR < times[0] && times[0] < times[1] && times[1] < times[2]).toBe(true);
			expect(times[2]).toBeLessThanOrEqual(last + 7 * DAY - HOUR);
			expect(times[2]).toBeGreaterThan(last + 6 * DAY - 12 * HOUR);
		}
	}
});

test('the next reminder is the first still to come, and there is none after the last', () => {
	const last = Date.parse('2026-03-02T14:00:00Z');
	expect(nextReminder(last, 0, last)?.kind).toBe('day1');
	expect(nextReminder(last, 0, last + DAY)?.kind).toBe('day2');
	expect(nextReminder(last, 0, last + 3 * DAY)?.kind).toBe('last');
	expect(nextReminder(last, 0, last + 7 * DAY)).toBeNull();
	expect(nextReminder(null, 0, last)).toBeNull();
});

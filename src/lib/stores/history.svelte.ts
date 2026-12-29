import { persist } from './persist.svelte';
import { activeProfileId } from './profiles.svelte';
import { renderMarkdown } from '$lib/utils/markdown';
import { calculateStreak, getStreakCalendar, type StreakResult, type CalendarMonth } from '$lib/utils/streak';
import { capHistory } from '$lib/utils/sync-core';
import type { Diff, Star } from '$lib/utils/sync';

// Persisted state
const _histories = persist<Record<string, Diff[]>>('difflog-histories', {});

// State accessors
export const histories = {
	get value() { return _histories.value; },
	set value(val: Record<string, Diff[]>) { _histories.value = val; }
};

// Derived state helpers
export function getHistory(): Diff[] {
	return activeProfileId.value ? _histories.value[activeProfileId.value] ?? [] : [];
}

export function getStreak(): StreakResult {
	const history = getHistory();
	const dates = history.map((d: Diff) => new Date(d.generated_at));
	return calculateStreak(dates);
}

export function getStreakCalendarData(): CalendarMonth[] {
	const streak = getStreak();
	const history = getHistory();
	const diffCounts = new Map<string, number>();
	for (const diff of history) {
		const d = new Date(diff.generated_at);
		const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
		diffCounts.set(iso, (diffCounts.get(iso) || 0) + 1);
	}
	return getStreakCalendar(streak.startDate, diffCounts);
}

// Internal helper
function setHistory(val: Diff[], profileId = activeProfileId.value): void {
	if (profileId) {
		_histories.value = { ..._histories.value, [profileId]: val };
	}
}

// Base mutations (no sync tracking — use operations.svelte.ts addDiff/deleteDiff instead)
/** Add a diff and return the old ones that no longer fit. Diffs with stars on them are kept. */
export function addDiffBase(entry: Diff, stars: Star[], profileId: string): Diff[] {
	const { kept, evicted } = capHistory([entry, ..._histories.value[profileId] ?? []], stars);
	setHistory(kept, profileId);
	return evicted;
}

export function deleteDiffBase(id: string, profileId = activeProfileId.value): void {
	if (!profileId) return;
	setHistory((_histories.value[profileId] ?? []).filter((d: Diff) => d.id !== id), profileId);
}

export function updateDiff(id: string, updates: Partial<Diff>): void {
	setHistory(getHistory().map((d) => (d.id === id ? { ...d, ...updates } : d)));
}

export function renderDiff(diff: Diff): string {
	if (!diff?.content) return '';
	return renderMarkdown(diff.content);
}

// Initialize history for a profile (called from profiles module)
export function initHistoryForProfile(id: string): void {
	if (!_histories.value[id]) {
		_histories.value = { ..._histories.value, [id]: [] };
	}
}

// Clean up history for a deleted profile
export function deleteHistoryForProfile(id: string): void {
	const { [id]: _, ...rest } = _histories.value;
	_histories.value = rest;
}

// Re-export types
export type { Diff, StreakResult, CalendarMonth };

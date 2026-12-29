/**
 * Pure time utilities — no Svelte reactivity.
 * Shared by both the web app and CLI.
 *
 * For reactive versions (auto-updating relative timestamps),
 * see time.svelte.ts which wraps timeAgo/daysSince with getNow().
 */

/** Human-readable relative time from a timestamp (ms since epoch). */
export function timeAgoFrom(dateStr: string, now: number): string {
  const date = new Date(dateStr);
  const diffMs = now - date.getTime();
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMs / 3600000);
  const nowDate = new Date(now);
  const midnightNow = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate());
  const midnightDate = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const diffDays = Math.round((midnightNow.getTime() - midnightDate.getTime()) / 86400000);

  if (diffMins < 1) return 'just now';
  if (diffMins < 60) return `${diffMins} min ago`;
  if (diffHours < 24) return diffHours === 1 ? '1 hour ago' : `${diffHours} hours ago`;
  if (diffDays === 1) return 'yesterday';
  if (diffDays < 7) return `${diffDays} days ago`;
  return date.toLocaleDateString();
}

/** Format a date string with specified options. */
export function formatDate(dateStr: string, options?: Intl.DateTimeFormatOptions): string {
  const date = new Date(dateStr);
  return date.toLocaleDateString('en-US', options);
}

/** Check if a date string is today. */
export function isToday(dateStr: string): boolean {
  return new Date(dateStr).toDateString() === new Date().toDateString();
}

/**
 * For a new diff, find today's diff it will replace (if asked to), and the diff before it.
 * The new diff covers the time since `previous`: measured from the replaced one it
 * would cover only the last few hours and lose the rest.
 */
export function findPreviousDiff<T extends { generated_at: string }>(
  history: T[],
  replaceToday: boolean
): { replaced?: T; previous?: T } {
  const [latest, before] = history;
  if (replaceToday && latest && isToday(latest.generated_at)) return { replaced: latest, previous: before };
  return { previous: latest };
}

/** Get the number of calendar days since a date (midnight-based, like timeAgoFrom). */
export function daysSinceFrom(dateStr: string, now: number): number {
  const date = new Date(dateStr);
  const nowDate = new Date(now);
  const midnightNow = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate());
  const midnightDate = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  return Math.round((midnightNow.getTime() - midnightDate.getTime()) / 86400000);
}

/** Get current date formatted for display. */
export function getCurrentDateFormatted(): string {
  return new Date().toLocaleDateString('en-US', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });
}

/**
 * Format diff metadata into a display string.
 * Uses system locale for date formatting.
 * Example: "Thursday, January 29, 2026 · Past 24 hours"
 */
export function formatDiffDate(generatedAt: string, windowDays?: number): string {
  const date = new Date(generatedAt);
  const dateStr = date.toLocaleDateString(undefined, {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });

  if (!windowDays) return dateStr;

  const windowStr = windowDays === 1 ? 'Past 24 hours' : `Past ${windowDays} days`;
  return `${dateStr} · ${windowStr}`;
}

/** Compact relative date string (e.g. "1d ago", "2w ago"). */
export function relativeDate(dateStr: string): string {
  const date = new Date(dateStr);
  const now = new Date();
  const midnightNow = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const midnightDate = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const days = Math.round((midnightNow.getTime() - midnightDate.getTime()) / 86400000);
  if (days === 0) return 'today';
  if (days === 1) return '1d ago';
  if (days < 7) return `${days}d ago`;
  const weeks = Math.floor(days / 7);
  if (weeks < 5) return `${weeks}w ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo ago`;
  return `${Math.floor(days / 365)}y ago`;
}

/**
 * Build the full renderable content for a diff.
 * Used by CardView, DiffContent, and star content lookup to ensure consistent data-p indices.
 */
export function buildDiffContent(diff: { content?: string | null }): string {
  return diff.content ?? '';
}

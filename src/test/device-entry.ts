// What a test can reach on a device. Bundled by device.ts.
export { profiles, activeProfileId, getProfile } from '$lib/stores/profiles.svelte';
export { getHistory, histories } from '$lib/stores/history.svelte';
export { getStars, bookmarks } from '$lib/stores/stars.svelte';
export { getTldrsAsArray } from '$lib/stores/tldrs.svelte';
export * from '$lib/stores/sync.svelte';
export { createProfile, addDiff, deleteDiff, addStar, removeStar, toggleStar, addTldr, shareDiff, unshareDiff } from '$lib/stores/operations.svelte';

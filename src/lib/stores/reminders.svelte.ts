/**
 * Reminders to generate the next diff, for the installed app. The server sends them,
 * as a web app can't wake itself up. See `$lib/utils/reminders` for when.
 */
import { browser } from '$app/environment';
import { persist } from './persist.svelte';
import { getProfile, isDemoProfile } from './profiles.svelte';
import { getHistory } from './history.svelte';
import { VAPID_PUBLIC_KEY } from '$lib/utils/reminders';

const settings = persist<{ enabled: boolean; declined?: boolean }>('difflog-reminders', { enabled: false });

let _available = $state(false);
let _busy = $state(false);
let _error = $state<string | null>(null);

export const reminders = {
	/** Whether this is the installed app, on a browser that can receive them */
	get available() { return _available; },
	get enabled() { return settings.value.enabled; },
	get busy() { return _busy; },
	get error() { return _error; }
};

export function initReminders(): void {
	if (!browser) return;
	const installed = window.matchMedia('(display-mode: standalone)').matches ||
		(navigator as { standalone?: boolean }).standalone === true; // iOS
	_available = installed && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

/** Offer them once, on the day of a diff */
export function shouldOfferReminders(): boolean {
	const latest = getHistory()[0];
	return _available && !settings.value.enabled && !settings.value.declined && !isDemoProfile() &&
		Notification.permission !== 'denied' &&
		!!latest && new Date(latest.generated_at).toDateString() === new Date().toDateString();
}

export function declineReminders(): void {
	settings.value = { ...settings.value, declined: true };
}

async function subscribe(): Promise<PushSubscription> {
	await navigator.serviceWorker.register('/sw-reminders.js');
	const { pushManager } = await navigator.serviceWorker.ready;
	const existing = await pushManager.getSubscription();
	if (existing) return existing;
	// Browsers that can't reach their push service may never answer
	return Promise.race([
		pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: VAPID_PUBLIC_KEY }),
		new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Your browser's notification service didn't answer. Try again later.")), 20_000))
	]);
}

async function call(method: 'POST' | 'DELETE', body: unknown): Promise<void> {
	const response = await fetch('/api/reminders', {
		method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
	});
	if (!response.ok) throw new Error('Could not reach the server. Try again later.');
}

/** What the schedule depends on. Reminders follow the active profile. */
function currentState() {
	const profile = getProfile();
	if (!profile || isDemoProfile(profile)) return null;
	const latest = getHistory()[0];
	return {
		// The server needs it only to hear about diffs from the profile's other devices
		profile_id: profile.syncedAt ? profile.id : null,
		last_diff_at: latest ? Date.parse(latest.generated_at) : null,
		utc_offset: -new Date().getTimezoneOffset()
	};
}

async function report(state: ReturnType<typeof currentState>): Promise<void> {
	const { endpoint, keys } = (await subscribe()).toJSON();
	await call('POST', { endpoint, p256dh: keys?.p256dh, auth: keys?.auth, ...state });
}

export async function enableReminders(): Promise<void> {
	if (_busy) return;
	_busy = true;
	_error = null;
	try {
		// Ask first: iOS only allows it straight after a tap
		if ((await Notification.requestPermission()) !== 'granted') {
			throw new Error('Notifications are blocked. Allow them for diff·log in your settings.');
		}
		const state = currentState() ?? { profile_id: null, last_diff_at: null, utc_offset: 0 };
		await report(state);
		reported = JSON.stringify(state);
		settings.value = { enabled: true };
	} catch (e) {
		// Brave has push messaging turned off by default
		_error = e instanceof DOMException && e.name === 'AbortError'
			? 'Your browser refused. In Brave, turn on "Use Google services for push messaging" under Privacy and security, then restart it.'
			: e instanceof Error ? e.message : 'Could not turn on reminders';
	} finally {
		_busy = false;
	}
}

export async function disableReminders(): Promise<void> {
	if (_busy) return;
	_busy = true;
	_error = null;
	try {
		const registration = await navigator.serviceWorker.getRegistration();
		const subscription = await registration?.pushManager.getSubscription();
		if (subscription) {
			// Once unsubscribed nothing can arrive, and the server forgets the address when it's refused
			await subscription.unsubscribe();
			await call('DELETE', { endpoint: subscription.endpoint }).catch(() => {});
		}
		settings.value = { enabled: false, declined: true };
	} catch (e) {
		_error = e instanceof Error ? e.message : 'Could not turn off reminders';
	} finally {
		_busy = false;
	}
}

let reported = '';

/** Tell the server on opening the app, and when there's a new diff or another profile. Runs in an effect. */
export function reportReminders(): void {
	if (!_available || !settings.value.enabled) return;
	const state = currentState();
	const key = JSON.stringify(state);
	if (!state || key === reported || Notification.permission !== 'granted') return;
	reported = key;
	report(state).catch((e) => {
		console.warn('Updating reminders failed:', e);
		if (reported === key) reported = ''; // Try again on the next change
	});
}

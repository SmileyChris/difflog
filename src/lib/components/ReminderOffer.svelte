<script lang="ts">
	import { reminders, shouldOfferReminders, enableReminders, declineReminders } from '$lib/stores/reminders.svelte';
</script>

{#if shouldOfferReminders()}
	<div class="reminder-offer" role="region" aria-label="Reminders">
		<p class="reminder-offer-text" aria-live="polite">{reminders.error ?? "Remind you when it's time for the next one?"}</p>
		<div class="reminder-offer-actions">
			<button class="btn-ghost btn-sm" onclick={declineReminders}>No thanks</button>
			<button class="btn-primary btn-sm" disabled={reminders.busy} onclick={enableReminders}>
				{reminders.error ? 'Try again' : 'Remind me'}
			</button>
		</div>
	</div>
{/if}

<style>
	.reminder-offer {
		position: fixed;
		left: 50%;
		bottom: 1rem;
		transform: translateX(-50%);
		width: min(26rem, calc(100vw - 2rem));
		padding: 0.875rem 1rem;
		background: var(--bg-card);
		border: 1px solid var(--accent-border);
		border-radius: var(--radius-lg);
		box-shadow: 0 8px 24px rgba(0, 0, 0, 0.5);
		z-index: 90;
	}

	.reminder-offer-text {
		margin: 0 0 0.75rem;
		font-size: 0.9rem;
		line-height: 1.4;
		color: var(--text-primary);
	}

	.reminder-offer-actions {
		display: flex;
		justify-content: flex-end;
		gap: 0.5rem;
	}

	/* Above the tab bar and the card footer */
	@media (max-width: 640px) {
		.reminder-offer {
			bottom: 5.75rem;
		}
	}
</style>

<script lang="ts">
	import { reminders, enableReminders, disableReminders } from '$lib/stores/reminders.svelte';
</script>

{#if reminders.available}
	<section class="reminder-setting">
		<div class="reminder-row">
			<div>
				<h2 class="reminder-title" id="reminder-title">Reminders</h2>
				<p class="reminder-note" id="reminder-note">The day after a diff, the day after that, and a last chance before a week is up</p>
			</div>
			<button
				class="reminder-switch"
				role="switch"
				aria-checked={reminders.enabled}
				aria-labelledby="reminder-title"
				aria-describedby="reminder-note"
				disabled={reminders.busy}
				onclick={() => (reminders.enabled ? disableReminders() : enableReminders())}
			><span class="reminder-knob"></span></button>
		</div>
		{#if reminders.error}
			<p class="reminder-error" role="alert">{reminders.error}</p>
		{/if}
	</section>
{/if}

<style>
	.reminder-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 1rem;
	}

	.reminder-title {
		font-size: 0.7rem;
		font-weight: 600;
		text-transform: uppercase;
		letter-spacing: 0.08em;
		color: var(--text-disabled);
		margin: 0 0 0.35rem;
	}

	.reminder-note {
		font-size: 0.8rem;
		line-height: 1.45;
		color: var(--text-subtle);
		margin: 0;
	}

	.reminder-error {
		font-size: 0.8rem;
		line-height: 1.45;
		color: var(--warning);
		margin: 0.6rem 0 0;
	}

	.reminder-switch {
		flex-shrink: 0;
		width: 2.75rem;
		height: 1.6rem;
		padding: 0.2rem;
		border: 1px solid var(--border-strong);
		border-radius: 1rem;
		background: var(--bg-chip);
		cursor: pointer;
		transition: background 0.15s, border-color 0.15s;
	}

	.reminder-knob {
		display: block;
		width: 1.05rem;
		height: 1.05rem;
		border-radius: 50%;
		background: var(--text-subtle);
		transition: transform 0.15s, background 0.15s;
	}

	.reminder-switch[aria-checked='true'] {
		background: var(--accent-bg);
		border-color: var(--accent);
	}

	.reminder-switch[aria-checked='true'] .reminder-knob {
		transform: translateX(1.15rem);
		background: var(--accent);
	}

	.reminder-switch:disabled {
		opacity: 0.5;
		cursor: wait;
	}
</style>

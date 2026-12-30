<script lang="ts">
	import { getProfile } from '$lib/stores/profiles.svelte';
</script>

<svelte:head>
	<title>Privacy - diff·log</title>
</svelte:head>

<article>
	<p class="about-intro"><strong class="brand-inline">diff<span class="brand-diamond">&#9670;</span>log</strong> is designed with privacy at its core. Your diffs, stars and API keys stay on your device unless you choose to sync them.</p>

	<div class="about-tldr">
		<h3 class="about-tldr-title">TL;DR</h3>
		<ul class="about-tldr-list">
			<li>Your data is stored in your browser, and your API keys only go to the providers they belong to</li>
			<li>Sync is optional. It encrypts your diffs, stars and keys, but not your profile's name and interests</li>
			<li>Minimal analytics (Cloudflare Web Analytics — no cookies, no personal data)</li>
		</ul>
	</div>

	<section>
		<h3>Local-First Architecture</h3>
		<p>Everything you create in diff·log — your profile, preferences, generated diffs, and starred items — is stored locally in your browser's localStorage. We don't get a copy unless you turn on sync. Generating a diff does send your interests to the services listed under <a href="#third-party">Third-Party Services</a>. If you clear your browser data or switch browsers, your local data will be lost unless you've enabled cloud sync.</p>
	</section>

	<section>
		<h3>API Key Storage</h3>
		<p>Your AI platform API keys are stored only in your browser's localStorage. When you generate a diff, your browser makes a direct request to the provider's API — our servers never see your keys. This means you have full control over your API usage and costs.</p>
	</section>

	<section>
		<h3>Optional Cloud Sync</h3>
		<p>If you enable cloud sync, your data is encrypted client-side using AES-256-GCM before being uploaded. The encryption key is derived from your password using PBKDF2 with 100,000 iterations. We store the encrypted result, not your password.</p>
		<p>Your password is what protects this data. If someone got hold of our database or took over our server, they could try to guess it, and a short or common password could be found. Use a long one that you don't use anywhere else. We can't reset it for you.</p>
		<p><strong>Not encrypted:</strong> your profile's name, languages, frameworks, tools, topics, depth and custom focus. Anyone who has your profile ID can see these, apart from the custom focus. We also store when you last synced, and fingerprints (hashes) of your content that show whether it has changed.</p>
		<p>Sync is entirely optional. diff·log works fully offline with local-only storage.</p>

		<h4><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="vertical-align: -0.1em; margin-right: 0.3rem;"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>Public Diff Sharing</h4>
		<p>With cloud sync enabled, you can optionally share individual diffs publicly. When you share a diff, it is stored unencrypted so anyone with the link can view it. Public diffs display your profile name alongside the content.</p>
		<p>You retain full control: unsharing a diff re-encrypts it and its public link stops working. Copies in Cloudflare's or a visitor's cache can last a few more minutes. Only the specific diffs you choose to share are public — all other data remains encrypted.</p>
	</section>

	<section>
		<h3>Optional Reminders</h3>
		<p>If you install the app and turn on reminders, we store the push address your browser gives us for that device, when your last diff was made, your time zone's offset, and when the next reminder is due. If your profile is synced we also store which profile it is, so that a diff made on another device counts too. We don't store your interests or diffs with it.</p>
		<p>Reminders travel, encrypted, through your browser maker's push service (Google, Apple, Mozilla or Microsoft). Turning them off deletes all of this. We also delete it if you uninstall the app, once a reminder can't be delivered, and after 180 days without opening it.</p>
	</section>

	<section>
		<h3>Minimal Analytics</h3>
		<p>diff·log uses Cloudflare Web Analytics, a privacy-first analytics service. It collects only aggregate page view metrics — no cookies, no personal identifiers, no cross-site tracking. We use this to understand basic usage patterns (which pages are visited) without collecting any information about individual users.</p>
		<p>We don't use tracking pixels or other third-party scripts. There are no cookies except what's strictly necessary for the application to function.</p>
	</section>

	<section id="third-party">
		<h3>Third-Party Services</h3>
		<p>diff·log interacts with the following external services:</p>
		<ul>
			<li><strong>AI and search providers</strong> (Anthropic, OpenAI, Google Gemini, DeepSeek, Perplexity, Serper) — Only the ones you choose. Your browser sends them your interests, custom focus, the news we found and the headlines of your previous diff. Their own privacy policies apply; we don't see these requests.</li>
			<li><strong>News sources</strong> (Hacker News, Lobsters, Lemmy, GitHub, Dev.to, endoflife.date) — Our server fetches these. It gets your list of interests to know what to look for, doesn't store it, and doesn't pass on who you are.</li>
			<li><strong>Jina Reader</strong> — When you ask for the TLDR of an article, your browser sends its address to r.jina.ai to get the text. If that fails, our server fetches the article.</li>
			<li><strong>Cloudflare</strong> — For hosting, optional sync storage, and privacy-first web analytics.</li>
		</ul>
	</section>

	<section>
		<h3>Data Deletion</h3>
		<p>To delete your local data, clear your browser's localStorage for this site.</p>
		<p>If you've enabled cloud sync, you can remove your profile from the server using the "Remove from server" option in profile settings. This requires re-entering your password and permanently deletes all synced data (profile, diffs, stars, and TLDRs) from our servers. Your local data is kept, and the profile reverts to local-only.</p>
	</section>

	{#if !getProfile()}
		<div class="about-cta">
			<a href="/setup" class="splash-cta">
				<span class="splash-cta-icon">&#9670;</span>
				Get Started
			</a>
		</div>
	{/if}
</article>

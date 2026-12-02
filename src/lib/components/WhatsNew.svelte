<script lang="ts">
	import { page } from '$app/state';
	import Icon from './Icon.svelte';
	import Modal from './Modal.svelte';

	/**
	 * What's new since you last looked: a short list, once, after the page has settled. Closing it
	 * any way (Got it, ✕, a swipe down) marks it seen, on every device you use.
	 */
	let { notes }: { notes: string[] } = $props();

	let open = $state(false);
	let done = false;
	let wasOpen = false;
	// Not over sign-in, someone's share link, or adding a gift (that opens its own sheet).
	const quietHere = $derived(/^\/(login|auth|s|u|add)(\/|$)/.test(page.url.pathname));

	$effect(() => {
		if (done || !notes.length || quietHere) return;
		const timer = setTimeout(() => {
			done = true;
			open = true;
		}, 900);
		return () => clearTimeout(timer);
	});
	$effect(() => {
		if (open) wasOpen = true;
		else if (wasOpen) {
			wasOpen = false;
			fetch('/api/updates', { method: 'POST' }).catch(() => {});
		}
	});
</script>

<Modal bind:open title="What’s new">
	<ul class="space-y-3.5">
		{#each notes as note, i (i)}
			<li class="flex gap-3">
				<span class="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-full bg-mustard-400 text-cocoa-950"><Icon name="sparkle" size={15} /></span>
				<span class="text-[15px] leading-snug">{note}</span>
			</li>
		{/each}
	</ul>
	{#snippet footer()}
		<button class="btn-primary w-full" onclick={() => (open = false)}>Got it</button>
	{/snippet}
</Modal>

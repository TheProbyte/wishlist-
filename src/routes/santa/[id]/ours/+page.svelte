<script lang="ts">
	import { enhance } from '$app/forms';
	import Avatar from '#lib/components/Avatar.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import Modal from '#lib/components/Modal.svelte';
	import ProductImage from '#lib/components/ProductImage.svelte';
	import { formatPrice } from '#lib/format.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const partnerFirst = $derived(data.partner?.name.split(' ')[0] ?? 'your partner');
	let adding = $state(false);
	let what = $state('');

	// Editing one idea: its name, price, link and note.
	let editId = $state<string | null>(null);
	let editOpen = $state(false);
	const editing = $derived(data.ideas.find((i) => i.id === editId) ?? null);
	function edit(id: string) {
		editId = id;
		editOpen = true;
	}
	const priceText = (cents: number | null, currency: string | null) => (cents == null ? '' : formatPrice(cents, currency));
</script>

<svelte:head><title>Ideas for you two · The Giver</title></svelte:head>

<a href="/santa/{data.exchange.id}" class="-mt-2 mb-3 inline-flex min-h-11 items-center gap-1 text-sm font-bold text-fg-faint hover:text-fg"><Icon name="chevron-left" size={18} />{data.exchange.name}</a>

<section class="mb-6">
	<div class="flex items-center gap-3">
		<span class="flex shrink-0">
			{#if data.me}<Avatar name={data.me.name} src={data.me.avatar_url} size={44} />{/if}
			{#if data.partner}<span class="-ml-3 rounded-full ring-3 ring-cocoa-950"><Avatar name={data.partner.name} src={data.partner.avatar_url} sticker={data.partner.sticker} size={44} /></span>{/if}
		</span>
		<h1 class="display text-[34px] leading-tight">Ideas for you two</h1>
	</div>
	<p class="mt-2 text-[15px] text-fg-muted">For you and {partnerFirst} together: something to do together, something for the house, something for the kids. Only the couple who draws you sees these, and you won’t see which one they pick.</p>
	{#if data.exchange.budget_cents}<p class="mt-1 text-sm font-bold text-mustard-400">{formatPrice(data.exchange.budget_cents, data.exchange.currency)} per couple</p>{/if}
</section>

<!-- Add one: paste a link (it's read like any gift) or just write the idea. -->
<form
	method="POST"
	action="?/add"
	class="card mb-6 p-4"
	use:enhance={() => {
		adding = true;
		return async ({ result, update }) => {
			await update({ reset: false });
			adding = false;
			if (result.type === 'success') what = '';
		};
	}}
>
	<label class="block">
		<span class="label">Add an idea</span>
		<div class="flex gap-2">
			<input class="field" name="what" bind:value={what} maxlength="2000" placeholder="Paste a link, or type an idea" autocomplete="off" />
			<button class="btn-primary shrink-0" disabled={adding || !what.trim()}>{adding ? 'Adding…' : 'Add'}</button>
		</div>
	</label>
	{#if form?.error}<p class="mt-3 text-sm font-bold text-rust-300">{form.error}</p>{:else if form?.notice}<p class="mt-3 text-sm text-fg-muted">{form.notice}</p>{/if}
</form>

{#if data.ideas.length}
	<ul class="space-y-2.5">
		{#each data.ideas as idea (idea.id)}
			<li class="card flex items-center gap-3 p-2.5">
				<ProductImage src={idea.image_url} alt={idea.title} size={112} seed={idea.id} class="h-14 w-14 shrink-0 rounded-[12px]" />
				<button class="min-w-0 flex-1 text-left" onclick={() => edit(idea.id)} aria-label="Edit {idea.title}">
					<span class="line-clamp-2 font-bold leading-snug">{idea.title}</span>
					<span class="mt-0.5 block truncate text-xs text-fg-faint">
						{#if idea.price_cents != null}<span class="font-bold text-mustard-400 tabular-nums">{formatPrice(idea.price_cents, idea.currency)}</span> · {/if}{idea.store ?? (idea.url ? 'Link' : 'Idea')}{idea.added_by ? ` · added by ${idea.added_by.split(' ')[0]}` : ''}
					</span>
					{#if idea.note}<span class="mt-0.5 line-clamp-1 block text-xs text-fg-muted italic">“{idea.note}”</span>{/if}
				</button>
				<form method="POST" action="?/remove" use:enhance class="shrink-0">
					<input type="hidden" name="id" value={idea.id} />
					<button class="grid h-10 w-10 place-items-center rounded-full text-fg-faint hover:bg-cocoa-800 hover:text-rust-300" aria-label="Remove {idea.title}"><Icon name="close" size={17} /></button>
				</form>
			</li>
		{/each}
	</ul>
{:else}
	<div class="rounded-[var(--radius-card)] border-2 border-dashed border-cocoa-700 px-5 py-8 text-center">
		<Icon name="gift" size={28} class="mx-auto text-mustard-400" />
		<p class="mt-2 font-bold">No ideas yet</p>
		<p class="mt-1 text-sm text-fg-muted">A board game for the two of you, a book you’d both read, something for your place.</p>
	</div>
{/if}

<Modal bind:open={editOpen} title="Edit idea">
	{#if editing}
		{#key editing.id}
			<form id="idea-edit" method="POST" action="?/save" class="space-y-4" use:enhance={() => async ({ result, update }) => { await update({ reset: false }); if (result.type === 'success') editOpen = false; }}>
				<input type="hidden" name="id" value={editing.id} />
				<label class="block"><span class="label">What is it</span><input class="field" name="title" required maxlength="200" value={editing.title} /></label>
				<label class="block"><span class="label">Price <span class="normal-case text-fg-faint">(optional)</span></span><input class="field" name="price" inputmode="decimal" placeholder="$40" value={priceText(editing.price_cents, editing.currency)} /></label>
				<label class="block"><span class="label">Link <span class="normal-case text-fg-faint">(optional)</span></span><input class="field" name="url" type="url" placeholder="https://" value={editing.url ?? ''} /></label>
				<label class="block"><span class="label">Note <span class="normal-case text-fg-faint">(optional)</span></span><input class="field" name="note" maxlength="300" placeholder="Colour, size, which one" value={editing.note ?? ''} /></label>
			</form>
		{/key}
	{/if}
	{#snippet footer()}
		<div class="flex justify-end gap-2">
			<button type="button" class="btn-quiet" onclick={() => (editOpen = false)}>Cancel</button>
			<button form="idea-edit" class="btn-primary">Save</button>
		</div>
	{/snippet}
</Modal>

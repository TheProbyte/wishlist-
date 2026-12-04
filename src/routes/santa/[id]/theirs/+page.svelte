<script lang="ts">
	import { enhance } from '$app/forms';
	import Avatar from '#lib/components/Avatar.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import ProductImage from '#lib/components/ProductImage.svelte';
	import Stars from '#lib/components/Stars.svelte';
	import { formatPrice } from '#lib/format.ts';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	const names = $derived(data.couple.map((p) => p.name.split(' ')[0]).join(' & '));
	const we = $derived(data.together ? 'We’ll' : 'I’ll');
</script>

<svelte:head><title>{names}’s ideas · The Giver</title></svelte:head>

<a href="/santa/{data.exchange.id}" class="-mt-2 mb-3 inline-flex min-h-11 items-center gap-1 text-sm font-bold text-fg-faint hover:text-fg"><Icon name="chevron-left" size={18} />{data.exchange.name}</a>

<section class="mb-6">
	<div class="flex items-center gap-3">
		<span class="flex shrink-0">
			{#each data.couple as p, k (p.id)}<span class="rounded-full {k ? '-ml-3 ring-3 ring-cocoa-950' : ''}"><Avatar name={p.name} src={p.avatar_url} sticker={p.sticker} size={44} /></span>{/each}
		</span>
		<h1 class="display text-[32px] leading-tight">{names}’s ideas together</h1>
	</div>
	<p class="mt-2 text-[15px] text-fg-muted">Things for the two of them. Pick one and it’s marked, so you don’t both buy it. Shh: they never see this.</p>
	{#if data.exchange.budget_cents}<p class="mt-1 text-sm font-bold text-mustard-400">{formatPrice(data.exchange.budget_cents, data.exchange.currency)} per couple</p>{/if}
</section>

{#if form?.error}<p class="mb-4 text-sm font-bold text-rust-300">{form.error}</p>{/if}

{#if data.ideas.length}
	<ul class="space-y-2.5">
		{#each data.ideas as idea (idea.id)}
			<li class="card p-2.5 {idea.ours ? 'ring-3 ring-teal-500' : ''} {idea.taken ? 'opacity-60' : ''}">
				<div class="flex items-center gap-3">
					<ProductImage src={idea.image_url} alt={idea.title} size={112} seed={idea.id} class="h-16 w-16 shrink-0 rounded-[12px]" />
					<div class="min-w-0 flex-1">
						<p class="line-clamp-2 font-bold leading-snug">{idea.title}</p>
						<p class="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-fg-faint">
							{#if idea.price_cents != null}<span class="font-bold text-mustard-400 tabular-nums">{formatPrice(idea.price_cents, idea.currency)}</span>{/if}
							{#if idea.url}<a href={idea.url} target="_blank" rel="noopener noreferrer" class="inline-flex min-h-8 items-center gap-1 font-bold hover:text-teal-300">{idea.store ?? 'See it'}<Icon name="external" size={11} /></a>{/if}
							{#if idea.from_list}<span class="font-bold text-teal-300">Also on {idea.from_list.split(' ')[0]}’s list</span>{/if}
						</p>
						{#if idea.rating}<span class="mt-0.5 flex"><Stars value={idea.rating} size={13} /></span>{/if}
						{#if idea.specifics.length}<p class="mt-0.5 text-xs text-fg-muted">{idea.specifics.map((sp) => `${sp.label}: ${sp.value}`).join(' · ')}</p>{/if}
						{#if idea.note}<p class="line-clamp-2 text-xs text-fg-muted italic">“{idea.note}”</p>{/if}
					</div>
				</div>
				{#if idea.ours}
					<form method="POST" action={idea.item_id ? '?/unclaimGift' : '?/unclaim'} use:enhance class="mt-2 flex items-center justify-between gap-2">
						<input type="hidden" name="id" value={idea.item_id ?? idea.id} />
						<span class="flex items-center gap-1.5 text-sm font-bold text-teal-300"><Icon name="check" size={16} />{idea.by === 'You' || !data.together ? 'You’re getting this' : `${idea.by ?? 'Your partner'} is getting this`}</span>
						{#if idea.mineToUndo}<button class="btn-ghost min-h-10 text-sm">Undo</button>{/if}
					</form>
				{:else if idea.taken}
					<p class="mt-2 flex items-center gap-1.5 text-sm font-bold text-fg-faint"><Icon name="check" size={16} />Someone’s already getting this</p>
				{:else if idea.chipping}
					<p class="mt-2 text-sm text-fg-muted">People are chipping in on this one on {idea.from_list?.split(' ')[0] ?? 'their'}’s list.</p>
				{:else}
					<form method="POST" action={idea.item_id ? '?/claimGift' : '?/claim'} use:enhance class="mt-2">
						<input type="hidden" name="id" value={idea.item_id ?? idea.id} />
						<button class="btn-teal w-full text-sm">{we} get this</button>
					</form>
				{/if}
			</li>
		{/each}
	</ul>
{:else}
	<div class="rounded-[var(--radius-card)] border-2 border-dashed border-cocoa-700 px-5 py-8 text-center">
		<Icon name="gift" size={28} class="mx-auto text-mustard-400" />
		<p class="mt-2 font-bold">No ideas together yet</p>
		<p class="mt-1 text-sm text-fg-muted">Their own wish lists are on the Secret Santa page. Ideas they add for the two of them will show up here.</p>
	</div>
{/if}

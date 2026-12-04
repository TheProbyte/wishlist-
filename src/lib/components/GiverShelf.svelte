<script lang="ts" module>
	export type GiverSort = 'rank' | 'rating' | 'price_asc' | 'price_desc' | 'store';
	const SORTS: { value: GiverSort; label: string; short: string }[] = [
		{ value: 'rank', label: 'Most wanted', short: 'Sort' },
		{ value: 'rating', label: 'Most hearts', short: 'Most hearts' },
		{ value: 'price_asc', label: 'Price: low to high', short: 'Price, low' },
		{ value: 'price_desc', label: 'Price: high to low', short: 'Price, high' },
		{ value: 'store', label: 'By store', short: 'By store' }
	];
	// The giver's choice of order: the same on every list on the page (someone's lists sit side
	// by side), and remembered on this phone for next time. Only ever changed in the browser.
	const order = $state<{ sort: GiverSort; loaded: boolean }>({ sort: 'rank', loaded: false });
</script>

<script lang="ts">
	import EmptyArt from './EmptyArt.svelte';
	import GiverGifts from './GiverGifts.svelte';
	import Icon from './Icon.svelte';
	import Modal from './Modal.svelte';
	import SizesCard from './SizesCard.svelte';
	import { enhance } from '$app/forms';
	import { onMount } from 'svelte';
	import { SIZE_FIELDS } from '#lib/sizes.ts';
	import { getPref, setPref } from '#lib/prefs.ts';
	import type { Category, GiverItem, Sizes } from '#lib/types.ts';


	/**
	 * What a giver browses: filters (category, price, store), an order to see them in, the
	 * person's sizes, and the gifts.
	 * `preview` is the owner looking at their own link: no claiming, no claim marks.
	 */
	let {
		items,
		categories,
		giverName,
		error = null,
		sizes = {},
		person = null,
		preview = false,
		sticky = false,
		dock = null,
		who = null
	}: {
		items: GiverItem[];
		categories: Category[];
		giverName: string;
		error?: string | null;
		sizes?: Sizes;
		person?: string | null;
		preview?: boolean;
		/** Stick the toolbar under the header (not inside a swipe strip, where it can't stick). */
		sticky?: boolean;
		/**
		 * Phones: the filters dock at the bottom, in thumb reach. 'tabs' above the tab bar, 'edge' at
		 * the bottom of the screen (share links have no tab bar), 'off' for a page that isn't the
		 * one showing (only one bar at a time). Null keeps them in place.
		 */
		dock?: 'tabs' | 'edge' | 'off' | null;
		/** Share links: who you're giving as, with a way to change it. */
		who?: { name: string } | null;
	} = $props();

	// The giver's name: shown in the bottom bar once known, and changeable there.
	let whoOpen = $state(false);
	// svelte-ignore state_referenced_locally
	let whoName = $state(who?.name ?? '');

	const PRICES = [
		{ id: 'u25', label: 'Under $25', test: (c: number) => c < 2500 },
		{ id: '25-50', label: '$25–50', test: (c: number) => c >= 2500 && c < 5000 },
		{ id: '50-100', label: '$50–100', test: (c: number) => c >= 5000 && c < 10000 },
		{ id: '100', label: '$100+', test: (c: number) => c >= 10000 }
	];

	let category = $state('all');
	let price = $state('any');

	/* Stores: the shop's name where the gift has one, else the website it's on (so a link to
	   target.com sits with gifts from "Target"); gifts with neither can be got anywhere. */
	const ANYWHERE = 'Anywhere';
	const keyOf = (name: string) =>
		name
			.toLowerCase()
			.replace(/\.(com|net|org|co|ca|us|co\.uk|com\.au)$/, '')
			.replace(/[^a-z0-9]/g, '');
	/** www.bestbuy.com → Bestbuy; amazon.co.uk → Amazon. */
	function siteName(url: string): string | null {
		try {
			const parts = new URL(url).hostname.replace(/^www\./, '').split('.');
			const label = parts.length >= 3 && parts[parts.length - 2].length <= 3 ? parts[parts.length - 3] : (parts[parts.length - 2] ?? parts[0]);
			return label ? label[0].toUpperCase() + label.slice(1) : null;
		} catch {
			return null;
		}
	}
	const storeKey = (i: GiverItem) => {
		const name = i.store?.trim() || (i.url ? siteName(i.url) : null);
		return name ? keyOf(name) : '';
	};
	// Each store once, A to Z (Anywhere last), with how many gifts are from it, under the shop's
	// own name where any gift gives one.
	const stores = $derived.by(() => {
		const byKey = new Map<string, { key: string; name: string; named: boolean; count: number }>();
		for (const i of items) {
			const key = storeKey(i);
			const named = i.store?.trim() || null;
			const s = byKey.get(key) ?? { key, name: named ?? (i.url ? siteName(i.url) : null) ?? ANYWHERE, named: !!named, count: 0 };
			if (named && !s.named) Object.assign(s, { name: named, named: true });
			s.count++;
			byKey.set(key, s);
		}
		return [...byKey.values()].sort((a, b) => Number(a.key === '') - Number(b.key === '') || a.name.localeCompare(b.name));
	});
	let store = $state<string | null>(null);
	const storeLabel = (key: string) => stores.find((s) => s.key === key)?.name ?? ANYWHERE;

	let sortOpen = $state(false);
	// Where the menu goes: up from the bar docked at the bottom of a phone, else down, unless
	// there's more room above. It's never taller than the room it has (it scrolls instead).
	let menuUp = $state(false);
	let menuMax = $state(480);
	function toggleSort(e: MouseEvent, docked: boolean) {
		e.stopPropagation();
		if (sortOpen) return void (sortOpen = false);
		const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
		const below = innerHeight - r.bottom - 20;
		const above = r.top - 20;
		menuUp = docked || (below < 300 && above > below);
		menuMax = Math.min(480, Math.max(160, menuUp ? above : below));
		sortOpen = true;
	}
	onMount(() => {
		if (order.loaded) return;
		const saved = getPref('giving:sort');
		if (SORTS.some((s) => s.value === saved)) order.sort = saved as GiverSort;
		order.loaded = true;
	});
	function pickSort(sort: GiverSort) {
		order.sort = sort;
		setPref('giving:sort', sort);
		sortOpen = false;
	}
	function pickStore(key: string | null) {
		store = store === key ? null : key;
		sortOpen = false;
	}

	const usedCategories = $derived(categories.filter((c) => items.some((i) => i.category_id === c.id)));
	const usedPrices = $derived(PRICES.filter((p) => items.some((i) => i.price_cents != null && p.test(i.price_cents))));
	const filtered = $derived(
		items.filter(
			(i) =>
				(category === 'all' || i.category_id === category) &&
				(price === 'any' || (i.price_cents != null && PRICES.find((p) => p.id === price)!.test(i.price_cents))) &&
				(store === null || storeKey(i) === store)
		)
	);
	// In the order picked. Ties keep the owner's own order; gifts with no price go last.
	const shown = $derived.by(() => {
		const sort = order.sort;
		if (sort === 'rank') return filtered;
		const byPrice = (dir: 1 | -1) => (a: GiverItem, b: GiverItem) =>
			a.price_cents == null || b.price_cents == null ? Number(a.price_cents == null) - Number(b.price_cents == null) : dir * (a.price_cents - b.price_cents);
		const storeAt = (i: GiverItem) => stores.findIndex((s) => s.key === storeKey(i));
		const list = [...filtered];
		if (sort === 'rating') list.sort((a, b) => b.rating - a.rating);
		if (sort === 'price_asc') list.sort(byPrice(1));
		if (sort === 'price_desc') list.sort(byPrice(-1));
		if (sort === 'store') list.sort((a, b) => storeAt(a) - storeAt(b));
		return list;
	});
	// By store: the gifts in a section per store.
	const groupBy = $derived(order.sort === 'store' ? (i: GiverItem) => storeLabel(storeKey(i)) : null);
	const savedSizes = $derived(SIZE_FIELDS.filter((f) => sizes[f.key]?.trim()));
	const covered = (i: GiverItem) => i.price_cents != null && i.chipped > 0 && i.chipped >= i.price_cents;
	const takenByOthers = (i: GiverItem) => (i.claimed >= i.quantity || covered(i)) && i.mine === 0 && i.myChip === 0 && i.ours === 0;
	const takenCount = $derived(items.filter(takenByOthers).length);
	// Everything spoken for (yours too), for the count at the top.
	const spokenFor = $derived(items.filter((i) => i.claimed >= i.quantity || covered(i)).length);
	// Most wanted: their own top three, big in a row above the rest, when nothing's filtered and
	// the list is long enough for it to help. Always the three they chose: one that's taken stays
	// here, marked taken, rather than the next one moving up and looking like their favourite.
	const lane = $derived(category === 'all' && price === 'any' && store === null && order.sort === 'rank' && items.length >= 6 ? items.slice(0, 3) : []);
	const rest = $derived(lane.length ? shown.filter((i) => !lane.includes(i)) : shown);
</script>


{#if preview}
	<div class="mb-4 flex gap-3 rounded-[var(--radius-card)] bg-teal-600/25 px-4 py-3 text-sm text-teal-300">
		<Icon name="gift" size={20} />
		<span><span class="font-bold">This is your list, as givers see it.</span> Who’s getting what is hidden from you here, even when you’re signed out, so it stays a surprise.</span>
	</div>
{/if}

{#if savedSizes.length}
	<!-- Their sizes, as the labels sewn into clothes. -->
	<div class="card mb-4 p-3.5">
		<p class="mb-2.5 flex items-center gap-2 text-sm font-bold"><Icon name="shirt" size={17} class="text-rust-300" />{person ? `${person.split(' ')[0]}’s sizes` : 'Sizes'}</p>
		<SizesCard {sizes} row />
	</div>
{/if}

{#snippet filters(up: boolean)}
	<div class="no-scrollbar -my-1 flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto py-1 pr-4 [mask-image:linear-gradient(to_right,black_calc(100%-1.5rem),transparent)]" data-no-swipe>
		{#if store !== null}
			<!-- Just one store: tap to see them all again. -->
			<button class="chip chip-on shrink-0" aria-label="Showing {storeLabel(store)} only. Show every store" onclick={() => (store = null)}>
				<Icon name="store" size={15} />{storeLabel(store)}<Icon name="close" size={13} />
			</button>
		{/if}
		{#if usedCategories.length > 1}
			<button class="chip shrink-0 {category === 'all' ? 'chip-on' : 'hover:text-fg'}" aria-pressed={category === 'all'} onclick={() => (category = 'all')}>All</button>
			{#each usedCategories as c (c.id)}
				<button class="chip shrink-0 {category === c.id ? 'chip-on' : 'hover:text-fg'}" aria-pressed={category === c.id} onclick={() => (category = category === c.id ? 'all' : c.id)}>
					<Icon name={c.icon} size={15} />{c.name}
				</button>
			{/each}
		{/if}
		{#if usedPrices.length > 1}
			{#if usedCategories.length > 1}<span class="mx-0.5 h-5 w-0.5 shrink-0 rounded-full bg-cocoa-700" aria-hidden="true"></span>{/if}
			<!-- Price: chips to tap, right there. -->
			{#each usedPrices as pr (pr.id)}
				<button class="chip shrink-0 {price === pr.id ? 'chip-on' : 'hover:text-fg'}" aria-pressed={price === pr.id} onclick={() => (price = price === pr.id ? 'any' : pr.id)}>{pr.label}</button>
			{/each}
		{/if}
		{#if usedCategories.length <= 1 && usedPrices.length <= 1}
			<span class="self-center text-sm font-bold text-fg-faint">{items.length} {items.length === 1 ? 'gift' : 'gifts'}{#if !preview && takenCount}&nbsp;· {takenCount} taken{/if}</span>
		{/if}
	</div>
	{#if items.length > 1}
		<!-- The order to see them in, and one store at a time. Opens upwards from the bar at the
		     bottom of a phone, downwards from the top. -->
		<div class="relative shrink-0">
			<button
				class="chip px-3 hover:text-fg {order.sort !== 'rank' ? 'chip-on' : ''}"
				aria-haspopup="menu"
				aria-expanded={sortOpen}
				onclick={(e) => toggleSort(e, up)}
			>
				<Icon name="sort" size={15} />{SORTS.find((x) => x.value === order.sort)?.short}
			</button>
			{#if sortOpen}
				<div
					role="menu"
					tabindex="-1"
					class="menu-in absolute right-0 z-40 w-60 overflow-y-auto overscroll-contain rounded-[16px] bg-cocoa-850 p-1.5 shadow-[0_4px_0_0_var(--color-edge),0_16px_40px_-10px_rgb(0_0_0/0.7)] ring-2 ring-cocoa-700 {menuUp ? 'bottom-full mb-3 origin-bottom-right' : 'top-full mt-2 origin-top-right'}"
					style="max-height: {menuMax}px"
					onclick={(e) => e.stopPropagation()}
					onkeydown={() => {}}
				>
					<p class="px-3 pt-1.5 pb-1 text-[11px] font-bold tracking-wide text-fg-faint uppercase">Sort</p>
					{#each SORTS as x (x.value)}
						<button role="menuitemradio" aria-checked={order.sort === x.value} class="flex min-h-11 w-full items-center justify-between gap-2 rounded-[10px] px-3 text-left text-sm font-bold {order.sort === x.value ? 'bg-cocoa-800 text-fg' : 'text-fg-muted hover:text-fg'}" onclick={() => pickSort(x.value)}>
							<span class="flex items-center gap-2">
								{#if x.value === 'rating'}<Icon name="heart" size={15} class="text-rust-300" />{:else if x.value === 'store'}<Icon name="store" size={15} class="text-mustard-400" />{/if}{x.label}
							</span>
							{#if order.sort === x.value}<Icon name="check" size={16} class="text-teal-300" />{/if}
						</button>
					{/each}
					{#if stores.length > 1}
						<div class="mx-2 my-1.5 h-0.5 rounded-full bg-cocoa-700" aria-hidden="true"></div>
						<p class="px-3 pt-1 pb-1 text-[11px] font-bold tracking-wide text-fg-faint uppercase">Only from</p>
						{#each stores as st (st.key)}
							<button role="menuitemradio" aria-checked={store === st.key} class="flex min-h-11 w-full items-center justify-between gap-2 rounded-[10px] px-3 text-left text-sm font-bold {store === st.key ? 'bg-cocoa-800 text-fg' : 'text-fg-muted hover:text-fg'}" onclick={() => pickStore(st.key)}>
								<span class="min-w-0 truncate">{st.name}</span>
								<span class="flex shrink-0 items-center gap-2 text-xs text-fg-faint">{st.count}{#if store === st.key}<Icon name="check" size={16} class="text-teal-300" />{/if}</span>
							</button>
						{/each}
					{/if}
				</div>
			{/if}
		</div>
	{/if}
{/snippet}

{#snippet whoLine()}
	{#if who && !preview}
		<button class="flex min-h-9 w-full items-center gap-2 px-2 text-left text-[13px] text-fg-muted" onclick={() => (whoOpen = true)}>
			<Icon name="user" size={15} class="shrink-0 text-teal-300" />
			{#if who.name}<span class="min-w-0 flex-1 truncate">Giving as <span class="font-bold text-fg">{who.name}</span></span><span class="shrink-0 font-bold text-teal-300">Change</span>
			{:else}<span class="min-w-0 flex-1 truncate">Pick a gift and tap <span class="font-bold text-teal-300">I’ll get this</span></span>{/if}
		</button>
	{/if}
{/snippet}

<!-- The filters. In place on bigger screens (sticking under the header on a share link); on
     phones they can dock at the bottom, in thumb reach. -->
<div class="{dock ? 'max-sm:hidden' : ''} {sticky ? 'sticky top-[var(--header-h)] z-30 -mx-4 bg-cocoa-950 px-4 py-2 sm:mx-0 sm:px-0' : ''} mb-3 flex flex-col gap-1">
	<div class="flex items-center gap-2">{@render filters(false)}</div>
	{#if who && !preview}<div class="hidden sm:block">{@render whoLine()}</div>{/if}
</div>
{#if dock === 'tabs' || dock === 'edge'}
	<div class="fixed inset-x-3 z-30 sm:hidden {dock === 'tabs' ? 'bottom-[calc(4.5rem+env(safe-area-inset-bottom))]' : 'bottom-[calc(0.75rem+env(safe-area-inset-bottom))]'}">
		<div class="rounded-[var(--radius-card)] bg-cocoa-900 p-1.5 shadow-[0_3px_0_0_var(--color-edge),0_12px_32px_-8px_rgb(0_0_0/0.75)] ring-2 ring-cocoa-700">
			{@render whoLine()}
			<div class="flex items-center gap-2">{@render filters(true)}</div>
		</div>
	</div>
{/if}

{#if !preview && spokenFor}
	<!-- At a glance: how much is already spoken for, and how much is left to choose from. -->
	<p class="mb-3 text-sm font-bold text-fg-muted">{spokenFor} of {items.length} taken · <span class="text-teal-300">{items.length - spokenFor} left to choose from</span></p>
{/if}
<GiverGifts items={rest} {lane} {groupBy} {categories} giverName={who?.name || giverName} {error} {preview} />
{#if who}
	<Modal bind:open={whoOpen} title="Who’s giving?">
		<form
			id="who-form"
			method="POST"
			action="?/name"
			use:enhance={() => async ({ result, update }) => {
				await update({ reset: false });
				if (result.type === 'success') whoOpen = false;
			}}
		>
			<p class="mb-4 text-sm text-fg-muted">Other givers see this name on the gifts you take, so nobody doubles up. The list owner never does.</p>
			<label class="block">
				<span class="label">Your name</span>
				<input class="field" name="name" required maxlength="40" bind:value={whoName} />
			</label>
		</form>
		{#snippet footer()}
			<div class="flex justify-end gap-2">
				<button type="button" class="btn-quiet" onclick={() => (whoOpen = false)}>Cancel</button>
				<button form="who-form" class="btn-teal">Save</button>
			</div>
		{/snippet}
	</Modal>
{/if}
<svelte:window onclick={() => (sortOpen = false)} onkeydown={(e) => e.key === 'Escape' && (sortOpen = false)} />
{#if shown.length === 0}
	<div class="py-10 text-center"><EmptyArt class="mx-auto mb-3 opacity-80" /><p class="text-sm text-fg-faint">{price !== 'any' ? 'Nothing here at that price. Try another.' : 'Nothing here. Try another.'}</p></div>
{/if}

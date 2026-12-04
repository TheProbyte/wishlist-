<script lang="ts">
	import { onMount } from 'svelte';
	import { fly } from 'svelte/transition';
	import { deserialize, enhance } from '$app/forms';
	import { goto, invalidateAll } from '$app/navigation';
	import Avatar from '#lib/components/Avatar.svelte';
	import GiftView from '#lib/components/GiftView.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import ItemCard from '#lib/components/ItemCard.svelte';
	import ItemEditor, { type Draft } from '#lib/components/ItemEditor.svelte';
	import Modal from '#lib/components/Modal.svelte';
	import PaperStrip from '#lib/components/PaperStrip.svelte';
	import PasteBar from '#lib/components/PasteBar.svelte';
	import ProductImage from '#lib/components/ProductImage.svelte';
	import { formatPrice } from '#lib/format.ts';
	import { holdDrag } from '#lib/holdDrag.ts';
	import { dur } from '#lib/motion.ts';
	import { getPref, setPref } from '#lib/prefs.ts';
	import { swipeRow } from '#lib/swipeRow.ts';
	import { isHidden, undoable } from '#lib/undo.svelte.ts';
	import type { PageProps } from './$types';

	/**
	 * Your couple's shared list in a couples Secret Santa, shown and edited just like your own
	 * lists: the same cards, paste bar, gift view and editor. Clearly marked as shared.
	 */
	let { data }: PageProps = $props();

	type Idea = (typeof data.ideas)[number];
	const partnerFirst = $derived(data.partner?.name.split(' ')[0] ?? 'your partner');
	const fromLabel = (name: string | null) => (!name ? 'a wish list' : name === data.me?.name ? 'your list' : `${name.split(' ')[0]}’s list`);
	const catIcon = (id: string | null) => (id ? (data.categories.find((c) => c.id === id)?.icon ?? null) : null);

	// Photos or rows, like your own lists (remembered on this phone).
	let view = $state<'grid' | 'row'>('grid');
	onMount(() => (view = getPref('view:couple') === 'row' ? 'row' : 'grid'));
	function toggleView() {
		view = view === 'grid' ? 'row' : 'grid';
		setPref('view:couple', view);
	}

	// A short note at the bottom of the screen.
	let bulkNote = $state<string | null>(null);
	function note(text: string, ms = 2800) {
		bulkNote = text;
		setTimeout(() => (bulkNote = null), ms);
	}
	async function post(action: string, body: Record<string, string>) {
		const fd = new FormData();
		for (const [k, v] of Object.entries(body)) fd.set(k, v);
		const res = await fetch(`?/${action}`, { method: 'POST', body: fd, headers: { 'x-sveltekit-action': 'true' } });
		return deserialize(await res.text());
	}

	// The paste bar: a link (read like any gift), a whole wish list or registry (pick from it), or
	// just an idea in words.
	let link = $state('');
	let adding = $state(false);
	async function addFrom(text: string) {
		const what = text.trim();
		if (!what || adding) return;
		adding = true;
		const result = await post('add', { what });
		adding = false;
		link = '';
		if (result.type === 'success') {
			const d = result.data as { found?: Found[]; foundFrom?: string; notice?: string | null } | undefined;
			if (d?.found) {
				found = d.found.map((g) => ({ ...g, pick: !g.already }));
				foundFrom = d.foundFrom ?? '';
				foundOpen = true;
				return;
			}
			await invalidateAll();
			note(d?.notice ?? 'Added');
		} else if (result.type === 'failure') note(String((result.data as { error?: string })?.error ?? 'Couldn’t add that.'), 4000);
		else note('Couldn’t add that. Try again.');
	}

	// The gift editor, the same as on your own lists.
	let editorOpen = $state(false);
	let draft = $state<Draft | null>(null);
	let plusOpen = $state(false);
	function addByHand() {
		plusOpen = false;
		draft = { title: '' };
		editorOpen = true;
	}
	function editIdea(idea: Idea) {
		viewSheet = false;
		// From someone's own list: changed there, so it stays the same everywhere.
		if (idea.item_id) {
			if (idea.edit_href) goto(idea.edit_href);
			return;
		}
		draft = { ...idea, images: idea.image_url ? [idea.image_url] : [] };
		editorOpen = true;
	}

	// One idea in full (tap a card).
	let viewingId = $state<string | null>(null);
	let viewSheet = $state(false);
	const viewing = $derived(data.ideas.find((i) => i.id === viewingId) ?? null);
	function openIdea(idea: Idea) {
		viewingId = idea.id;
		viewSheet = true;
	}
	async function rate(idea: Idea, rating: number) {
		if (idea.item_id) return;
		await post('rate', { id: idea.id, rating: String(rating) });
		await invalidateAll();
	}
	// What's on screen: ideas waiting to be deleted (Undo still showing) are left out.
	const shown = $derived(data.ideas.filter((i) => !isHidden(`idea:${i.id}`)));
	const short = (t: string) => (t.length > 28 ? `${t.slice(0, 26).trimEnd()}…` : t);
	/** Delete ideas: gone from the screen now, with Undo for a few seconds before the server is
	 *  told. Gifts from your own lists only come off this list; they stay on yours. */
	function takeOff(ids: string[]) {
		if (!ids.length) return;
		if (viewingId && ids.includes(viewingId)) viewSheet = false;
		stopSelecting();
		const gone = data.ideas.filter((i) => ids.includes(i.id));
		const what = ids.length === 1 ? `“${short(gone[0]?.title ?? 'idea')}”` : `${ids.length} ideas`;
		undoable({
			message: gone.some((i) => i.item_id) ? `Took ${what} off the shared list` : `Deleted ${what}`,
			requests: [{ url: `/santa/${data.exchange.id}/ours?/remove`, body: { ids } }],
			keys: ids.map((id) => `idea:${id}`),
			revert: () => {},
			done: (ok) => {
				if (ok) invalidateAll();
				else note('Couldn’t do that, so it’s back.');
			}
		});
	}

	// Select several: hold a card (or tap Select), tick some, delete them together.
	let selecting = $state(false);
	let selected = $state<string[]>([]);
	const isSelected = (id: string) => selected.includes(id);
	function toggleSelect(id: string) {
		selected = isSelected(id) ? selected.filter((x) => x !== id) : [...selected, id];
	}
	function startSelecting(first?: string) {
		plusOpen = false;
		selecting = true;
		selected = first ? [first] : [];
	}
	function stopSelecting() {
		selecting = false;
		selected = [];
	}
	const allSelected = $derived(shown.length > 0 && shown.every((i) => selected.includes(i.id)));

	// Adding from your own wish list (and your kids'): tick the ones you'd both love.
	let pickOpen = $state(false);
	let picked = $state<string[]>([]);
	let pickBusy = $state(false);
	const groups = $derived.by(() => {
		const out: { name: string; gifts: typeof data.mine }[] = [];
		for (const g of data.mine) {
			const name = g.kid ? `${g.kid}’s list` : 'Your wish list';
			const at = out.find((o) => o.name === name);
			if (at) at.gifts.push(g);
			else out.push({ name, gifts: [g] });
		}
		return out;
	});
	function togglePick(id: string) {
		picked = picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id];
	}
	// A pasted wish list or registry: its gifts, to pick from (all ticked but the ones already here).
	type Found = { title: string; url: string | null; image_url: string | null; price_cents: number | null; currency: string | null; store: string | null; already: boolean };
	let found = $state<(Found & { pick: boolean })[]>([]);
	let foundFrom = $state('');
	let foundOpen = $state(false);
	let foundBusy = $state(false);
	const foundPicked = $derived(found.filter((g) => g.pick));
</script>

<svelte:head><title>You & {partnerFirst} · The Giver</title></svelte:head>

<!-- The top, like any list's: its paper, then its name. Marked as shared. -->
<div class="relative -mt-3 sm:mt-0">
	<PaperStrip wrap="plaid" occasion="christmas" height="h-[60px] sm:h-20" />
	<a href="/santa/{data.exchange.id}" class="absolute top-2.5 left-2.5 grid h-10 w-10 place-items-center rounded-full bg-cocoa-950/85 text-fg shadow-[0_2px_0_0_var(--color-edge)] active:scale-95" aria-label="Back to {data.exchange.name}">
		<Icon name="chevron-left" size={22} />
	</a>
	<span class="absolute top-2.5 right-2.5 flex rounded-full bg-cocoa-950/85 p-1 shadow-[0_2px_0_0_var(--color-edge)]">
		{#if data.me}<Avatar name={data.me.name} src={data.me.avatar_url} size={30} />{/if}
		{#if data.partner}<span class="-ml-2 rounded-full ring-2 ring-cocoa-950"><Avatar name={data.partner.name} src={data.partner.avatar_url} sticker={data.partner.sticker} size={30} /></span>{/if}
	</span>
</div>
<h1 class="display mt-3 text-[30px] leading-[1.08] break-words sm:text-[44px]">You &amp; {partnerFirst}</h1>
<p class="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm font-bold text-fg-muted">
	<span class="inline-flex items-center gap-1 rounded-full bg-teal-600 px-2 py-0.5 text-xs text-cream"><Icon name="people" size={13} />Shared list</span>
	<span>Ideas for you two · {data.exchange.name}</span>
	{#if data.exchange.budget_cents}<span class="pill bg-mustard-400/20 text-mustard-300">{formatPrice(data.exchange.budget_cents, data.exchange.currency)} per couple</span>{/if}
</p>
<p class="mt-1.5 mb-4 text-sm text-fg-faint">You and {partnerFirst} both add to it. Only the couple who draws you sees it, and you won’t see what they pick.</p>

<PasteBar bind:value={link} onsubmit={addFrom} onpastelink={addFrom} onplus={() => (plusOpen = true)} class="mb-4 sm:mb-6" />

<div class="mb-3 flex items-center gap-2">
	<p class="min-w-0 flex-1 text-sm font-bold text-fg-faint">{adding ? 'Adding…' : `${shown.length} ${shown.length === 1 ? 'idea' : 'ideas'}`}</p>
	{#if data.mine.length}
		<button class="chip shrink-0 hover:text-fg" onclick={() => { picked = []; pickOpen = true; }}><Icon name="plus" size={15} />From your list</button>
	{/if}
	{#if shown.length}
		<button class="chip w-9 shrink-0 justify-center px-0 hover:text-fg {selecting ? 'chip-on' : ''}" aria-label="Select several" aria-pressed={selecting} onclick={() => (selecting ? stopSelecting() : startSelecting())}>
			<Icon name="check-box" size={17} />
		</button>
	{/if}
	<button class="chip w-9 shrink-0 justify-center px-0 hover:text-fg" aria-label={view === 'grid' ? 'Show as a list' : 'Show as photos'} onclick={toggleView}>
		<Icon name={view === 'grid' ? 'rows' : 'grid'} size={17} />
	</button>
</div>

{#if shown.length}
	<div class="@container">
		<div class={view === 'row' ? 'grid grid-cols-1 gap-2 @xl:grid-cols-2 @xl:gap-3 @4xl:grid-cols-3' : 'grid grid-cols-2 gap-2.5 @xl:gap-5 @[38rem]:grid-cols-3 @4xl:grid-cols-4'} role="list">
			{#each shown as idea (idea.id)}
				<div
					class="relative"
					role="listitem"
					data-gift={idea.id}
					use:swipeRow={{ enabled: view === 'row' && !selecting, onleft: () => takeOff([idea.id]) }}
					use:holdDrag={{ id: idea.id, enabled: !selecting, draggable: false, onhold: (id) => startSelecting(id) }}
				>
					{#if view === 'row'}
						<!-- Under the row, what a swipe to the left does. -->
						<span class="swipe-under pointer-events-none absolute inset-0 flex items-center justify-end rounded-[var(--radius-card)] px-5 text-sm font-bold" aria-hidden="true">
							<span class="swipe-del flex items-center gap-1.5 text-cream">Delete<Icon name="close" size={18} /></span>
						</span>
					{/if}
					<ItemCard
						item={idea}
						layout={view}
						icon={catIcon(idea.category_id)}
						onopen={() => (selecting ? toggleSelect(idea.id) : openIdea(idea))}
						onrate={idea.item_id || selecting ? undefined : (r) => rate(idea, r)}
						selected={selecting ? isSelected(idea.id) : null}
					/>
					{#if idea.item_id && !selecting}
						<!-- From someone's own list: kept in step with it. -->
						<span class="pointer-events-none absolute {view === 'row' ? 'right-2 bottom-2' : 'top-2.5 right-2.5'} z-10 rounded-full bg-cocoa-950/85 px-2 py-0.5 text-[11px] font-bold text-teal-300 shadow-[0_2px_0_0_var(--color-edge)]">From {fromLabel(idea.from_list)}</span>
					{/if}
				</div>
			{/each}
		</div>
	</div>
{:else}
	<div class="rounded-[var(--radius-card)] border-2 border-dashed border-cocoa-700 px-5 py-8 text-center">
		<Icon name="gift" size={28} class="mx-auto text-mustard-400" />
		<p class="mt-2 font-bold">No ideas yet</p>
		<p class="mt-1 text-sm text-fg-muted">Paste a link or a whole wish list above, add from your own list, or tap + to write one in: a board game for the two of you, something for your place, something for the kids.</p>
	</div>
{/if}

<!-- Select several: the action bar sits above the tab bar while selecting. -->
{#if selecting}
	<div class="fixed inset-x-0 bottom-[calc(4rem+env(safe-area-inset-bottom))] z-40 px-3 sm:bottom-5" transition:fly={{ y: 90, duration: dur(220), opacity: 1 }}>
		<div class="mx-auto flex max-w-3xl items-center gap-1.5 rounded-[var(--radius-card)] bg-cocoa-900 p-2 shadow-[0_4px_0_0_var(--color-edge),0_16px_40px_-10px_rgb(0_0_0/0.7)] ring-2 ring-cocoa-700">
			<button class="btn-quiet grid min-h-10 w-10 place-items-center px-0" aria-label="Stop selecting" onclick={stopSelecting}><Icon name="close" size={18} /></button>
			<span class="text-sm font-bold whitespace-nowrap">{selected.length}<span class="hidden min-[400px]:inline">{' picked'}</span></span>
			<button class="btn-quiet min-h-10 px-2 text-sm" onclick={() => (selected = allSelected ? [] : shown.map((i) => i.id))}>{allSelected ? 'None' : 'All'}</button>
			<span class="flex-1"></span>
			<button class="btn-danger min-h-10 px-3 text-sm" disabled={!selected.length} onclick={() => takeOff([...selected])}>Delete</button>
		</div>
	</div>
{/if}

{#if bulkNote}
	<div class="pointer-events-none fixed inset-x-0 bottom-[calc(8.75rem+env(safe-area-inset-bottom))] z-40 flex justify-center px-4 sm:bottom-6" role="status">
		<p class="rise rounded-[14px] bg-cocoa-800 px-3.5 py-2.5 text-[13px] font-bold text-fg shadow-[0_3px_0_0_var(--color-edge)] ring-2 ring-cocoa-700">{bulkNote}</p>
	</div>
{/if}

<!-- One idea in full. -->
<Modal bind:open={viewSheet}>
	{#snippet header()}<div class="h-2"></div>{/snippet}
	{#if viewing}
		<div class="-mt-2">
			<GiftView
				item={viewing}
				category={viewing.category_id ? data.categories.find((c) => c.id === viewing.category_id) : undefined}
				onedit={!viewing.item_id || viewing.edit_href ? () => editIdea(viewing) : undefined}
				editLabel={viewing.item_id ? 'Edit on your list' : 'Edit'}
				onrate={viewing.item_id ? undefined : (r) => rate(viewing, r)}
			/>
			<div class="mt-5 rounded-[16px] bg-cocoa-850 p-3.5 text-sm">
				{#if viewing.item_id}
					<p class="text-fg-muted">From {fromLabel(viewing.from_list)}. It’s kept in step with it: change it there{viewing.edit_href ? '' : ` (it’s ${viewing.from_list?.split(' ')[0] ?? 'theirs'}’s)`}, and whoever gets it, it’s taken in both places.</p>
				{:else if viewing.added_by}
					<p class="text-fg-muted">Added by {viewing.added_by === data.me?.name ? 'you' : viewing.added_by.split(' ')[0]}, for the two of you.</p>
				{/if}
				<button class="btn-quiet mt-2 min-h-10 px-0 text-sm text-rust-300 hover:text-rust-300" onclick={() => viewing && takeOff([viewing.id])}>Take off the shared list</button>
			</div>
		</div>
	{/if}
</Modal>

<!-- +: add by hand, or from your own list. -->
<Modal bind:open={plusOpen} title="Add to your shared list">
	<div class="space-y-2">
		<button class="card flex w-full items-center gap-3 p-4 text-left" onclick={addByHand}>
			<span class="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-cocoa-950 text-mustard-400"><Icon name="tag" size={20} /></span>
			<span class="min-w-0 flex-1"><span class="block font-bold">Add by hand</span><span class="block text-sm text-fg-muted">Write it in: name, price, photo, details</span></span>
		</button>
		{#if data.mine.length}
			<button class="card flex w-full items-center gap-3 p-4 text-left" onclick={() => { plusOpen = false; picked = []; pickOpen = true; }}>
				<span class="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-cocoa-950 text-teal-300"><Icon name="gift" size={20} /></span>
				<span class="min-w-0 flex-1"><span class="block font-bold">From your list</span><span class="block text-sm text-fg-muted">Gifts you’d both love, kept in step with your list</span></span>
			</button>
		{/if}
		<p class="px-1 pt-2 text-sm text-fg-faint">Tip: paste a link, or a whole Amazon wish list or registry, into the bar at the top.</p>
	</div>
</Modal>

<ItemEditor bind:open={editorOpen} {draft} categories={data.categories} saveLabel="Save idea" ondrop={(id) => takeOff([id])} onfail={(m) => note(m, 3500)} />

<!-- A wish list or registry that was pasted in: tick what to add. -->
<Modal bind:open={foundOpen} title="Found {found.length} {found.length === 1 ? 'gift' : 'gifts'}">
	<form
		id="pick-found"
		method="POST"
		action="?/addMany"
		use:enhance={() => {
			foundBusy = true;
			return async ({ result, update }) => {
				await update({ reset: false });
				foundBusy = false;
				if (result.type === 'success') foundOpen = false;
			};
		}}
	>
		<input type="hidden" name="items" value={JSON.stringify(foundPicked.map(({ pick: _p, already: _a, ...g }) => g))} />
		<p class="mb-4 text-sm text-fg-muted">From that {foundFrom} list. Untick any you don’t both want.</p>
		<div class="space-y-2">
			{#each found as g, i (i)}
				<label class="relative flex items-center gap-3 rounded-[14px] p-2 ring-3 transition {g.already ? 'opacity-50' : 'cursor-pointer'} {g.pick ? 'bg-cocoa-800 ring-mustard-400' : 'bg-cocoa-850 ring-transparent'}">
					<input type="checkbox" class="sr-only" checked={g.pick} disabled={g.already} onchange={() => (g.pick = !g.pick)} />
					<ProductImage src={g.image_url} alt={g.title} size={96} seed={g.url ?? g.title} class="h-12 w-12 shrink-0 rounded-[10px]" />
					<span class="min-w-0 flex-1">
						<span class="line-clamp-2 text-sm font-bold leading-snug">{g.title}</span>
						<span class="block text-xs text-fg-faint">{g.already ? 'Already on here' : g.price_cents != null ? formatPrice(g.price_cents, g.currency) : ''}</span>
					</span>
					<span class="grid h-7 w-7 shrink-0 place-items-center rounded-full {g.pick ? 'bg-mustard-400 text-cocoa-950' : 'bg-cocoa-700 text-transparent'}"><Icon name="check" size={15} /></span>
				</label>
			{/each}
		</div>
	</form>
	{#snippet footer()}
		<div class="flex justify-end gap-2">
			<button type="button" class="btn-quiet" onclick={() => (foundOpen = false)}>Cancel</button>
			<button form="pick-found" class="btn-primary" disabled={!foundPicked.length || foundBusy}>{foundBusy ? 'Adding…' : foundPicked.length ? `Add ${foundPicked.length}` : 'Pick some'}</button>
		</div>
	{/snippet}
</Modal>

<!-- Your own wish list (and your kids'), to add from. Just what's on it: never who's getting what. -->
<Modal bind:open={pickOpen} title="Add from your list">
	<form
		id="pick-own"
		method="POST"
		action="?/addFromList"
		use:enhance={() => {
			pickBusy = true;
			return async ({ result, update }) => {
				await update({ reset: false });
				pickBusy = false;
				if (result.type === 'success') pickOpen = false;
			};
		}}
	>
		<p class="mb-4 text-sm text-fg-muted">Pick the gifts you’d both love. They stay on your list too, and stay in step: whoever gets one, it’s taken in both places.</p>
		{#each groups as g (g.name)}
			<p class="mt-4 mb-2 text-sm font-bold text-fg-faint first:mt-0">{g.name}</p>
			<div class="space-y-2">
				{#each g.gifts as gift (gift.id)}
					{@const on = picked.includes(gift.id)}
					<label class="relative flex items-center gap-3 rounded-[14px] p-2 ring-3 transition {gift.added ? 'opacity-50' : 'cursor-pointer'} {on ? 'bg-cocoa-800 ring-mustard-400' : 'bg-cocoa-850 ring-transparent'}">
						<input type="checkbox" name="ids" value={gift.id} class="sr-only" checked={on} disabled={gift.added} onchange={() => togglePick(gift.id)} />
						<ProductImage src={gift.image_url} alt={gift.title} size={96} seed={gift.id} class="h-12 w-12 shrink-0 rounded-[10px]" />
						<span class="min-w-0 flex-1">
							<span class="line-clamp-2 text-sm font-bold leading-snug">{gift.title}</span>
							<span class="block text-xs text-fg-faint">{gift.added ? 'Already on here' : gift.price_cents != null ? formatPrice(gift.price_cents, gift.currency) : ''}</span>
						</span>
						<span class="grid h-7 w-7 shrink-0 place-items-center rounded-full {on ? 'bg-mustard-400 text-cocoa-950' : 'bg-cocoa-700 text-transparent'}"><Icon name="check" size={15} /></span>
					</label>
				{/each}
			</div>
		{/each}
	</form>
	{#snippet footer()}
		<div class="flex justify-end gap-2">
			<button type="button" class="btn-quiet" onclick={() => (pickOpen = false)}>Cancel</button>
			<button form="pick-own" class="btn-primary" disabled={!picked.length || pickBusy}>{pickBusy ? 'Adding…' : picked.length ? `Add ${picked.length}` : 'Pick some'}</button>
		</div>
	{/snippet}
</Modal>

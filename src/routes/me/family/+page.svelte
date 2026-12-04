<script lang="ts">
	import { enhance } from '$app/forms';
	import { goto } from '$app/navigation';
	import Avatar from '#lib/components/Avatar.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import Modal from '#lib/components/Modal.svelte';
	import SizeFields from '#lib/components/SizeFields.svelte';
	import SizesCard from '#lib/components/SizesCard.svelte';
	import { countdownLabel, occasionDate } from '#lib/format.ts';
	import { shell } from '#lib/shell.svelte.ts';
	import type { Kid } from '#lib/types.ts';
	import type { PageProps } from './$types';

	/** Family: your partner, and the kids you keep wish lists for (their birthdays and sizes). */
	let { data, form }: PageProps = $props();

	// Your partner: pick from your circles; they say yes on their side.
	let partnerPick = $state(false);
	let confirmUnlink = $state(false);
	const first = (name: string) => name.split(' ')[0];

	let editing = $state<Kid | null>(null);
	let open = $state(false);
	let confirmRemove = $state(false);
	function edit(kid: Kid) {
		editing = kid;
		confirmRemove = false;
		open = true;
	}
	async function addKid() {
		shell.request = 'new-kid';
		await goto('/');
	}
</script>

<svelte:head><title>Family · The Giver</title></svelte:head>

<a href="/me" class="-mt-2 mb-3 inline-flex min-h-11 items-center gap-1 text-sm font-bold text-fg-faint hover:text-fg"><Icon name="chevron-left" size={18} />You</a>
<h1 class="display accent-bar mb-2 text-[34px] leading-tight">Family</h1>
<p class="mb-6 max-w-lg text-fg-muted">Your partner, and wish lists for your kids: you pick what goes on them, and they’re clearly labelled with their names when you share them.</p>

{#if data.partners}
	<!-- Your partner: linked once, and couples Secret Santas pair you up by themselves. -->
	<section class="mb-8">
		<h2 class="mb-3 text-lg font-bold">Your partner</h2>
		{#if data.partners.partner}
			{@const p = data.partners.partner}
			<div class="card flex items-center gap-3 p-4">
				<Avatar name={p.name} src={p.avatar_url} sticker={p.sticker} size={44} />
				<span class="min-w-0 flex-1">
					<span class="block truncate font-bold">{p.name}</span>
					<span class="block text-sm text-fg-muted">In couples Secret Santas, you two pair up by yourselves.</span>
				</span>
				<form method="POST" action="?/dropPartner" use:enhance={() => async ({ update }) => { await update(); confirmUnlink = false; }} class="shrink-0">
					<input type="hidden" name="id" value={p.id} />
					{#if confirmUnlink}<button class="btn-danger min-h-10 text-sm">Unlink</button>{:else}<button type="button" class="btn-quiet min-h-10 text-sm" onclick={() => (confirmUnlink = true)}>Unlink</button>{/if}
				</form>
			</div>
		{:else}
			{#each data.partners.askingMe as p (p.id)}
				<div class="card mb-3 flex flex-wrap items-center gap-3 p-4 ring-3 ring-mustard-400">
					<Avatar name={p.name} src={p.avatar_url} sticker={p.sticker} size={44} />
					<span class="min-w-0 flex-1"><span class="block font-bold">{first(p.name)} says you’re partners</span><span class="block text-sm text-fg-muted">Say yes and couples Secret Santas pair you up by themselves.</span></span>
					<div class="flex w-full gap-2 sm:w-auto">
						<form method="POST" action="?/dropPartner" use:enhance class="flex-1"><input type="hidden" name="id" value={p.id} /><button class="btn-quiet w-full text-sm">Not now</button></form>
						<form method="POST" action="?/acceptPartner" use:enhance class="flex-1"><input type="hidden" name="id" value={p.id} /><button class="btn-primary w-full text-sm">Yes, that’s us</button></form>
					</div>
				</div>
			{/each}
			{#if data.partners.asked}
				{@const p = data.partners.asked}
				<div class="card flex items-center gap-3 p-4">
					<Avatar name={p.name} src={p.avatar_url} sticker={p.sticker} size={44} />
					<span class="min-w-0 flex-1"><span class="block font-bold">Waiting for {first(p.name)}</span><span class="block text-sm text-fg-muted">They’ll see it on their Family page.</span></span>
					<form method="POST" action="?/dropPartner" use:enhance class="shrink-0"><input type="hidden" name="id" value={p.id} /><button class="btn-quiet min-h-10 text-sm">Cancel</button></form>
				</div>
			{:else if !data.partners.askingMe.length}
				<button class="card flex w-full items-center gap-3 p-4 text-left transition active:translate-y-0.5" onclick={() => (partnerPick = true)}>
					<span class="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-cocoa-950 text-rust-300"><Icon name="people" size={22} /></span>
					<span class="min-w-0 flex-1"><span class="block font-bold">Add your partner</span><span class="block text-sm text-fg-muted">Your spouse or partner: couples Secret Santas pair you up by themselves.</span></span>
					<Icon name="chevron-right" size={18} class="shrink-0" />
				</button>
			{/if}
		{/if}
		{#if form?.partnerError}<p class="mt-3 text-sm font-bold text-rust-300">{form.partnerError}</p>{/if}
	</section>

	<Modal bind:open={partnerPick} title="Who’s your partner?">
		{#if data.mates.length}
			<p class="mb-4 text-sm text-fg-muted">They’ll be asked to say yes. Only people in your circles are here.</p>
			<div class="space-y-2">
				{#each data.mates as m (m.id)}
					<form method="POST" action="?/askPartner" use:enhance={() => async ({ update }) => { await update(); partnerPick = false; }}>
						<input type="hidden" name="id" value={m.id} />
						<button class="flex w-full items-center gap-3 rounded-[14px] bg-cocoa-850 p-2.5 text-left transition hover:bg-cocoa-800 active:scale-[0.99]">
							<Avatar name={m.name} src={m.avatar_url} sticker={m.sticker} size={40} />
							<span class="min-w-0 flex-1 truncate font-bold">{m.name}</span>
							<Icon name="chevron-right" size={18} class="shrink-0 text-fg-faint" />
						</button>
					</form>
				{/each}
			</div>
		{:else}
			<p class="text-sm text-fg-muted">Your partner needs to be in one of your circles first. Invite them to a circle from the People tab, then come back here.</p>
		{/if}
	</Modal>
{/if}

<div class="mb-6 grid gap-3 sm:grid-cols-2">
	{#each data.kids as kid, i (kid.id)}
		{@const bday = kid.birthday ? occasionDate('birthday', kid.birthday) : null}
		<div class="card rise p-4" style="--i: {i}">
			<div class="flex items-center gap-3">
				<Avatar name={kid.name} size={48} />
				<div class="min-w-0 flex-1">
					<p class="display truncate text-xl">{kid.name}</p>
					<p class="text-xs font-bold text-fg-faint">{bday ? `Birthday ${countdownLabel(bday)}` : 'No birthday saved'}</p>
				</div>
				<a href="/lists/mst_{kid.id}" class="btn-quiet px-3 text-sm">Lists</a>
				<button class="btn-ghost px-3 text-sm" onclick={() => edit(kid)}>Edit</button>
			</div>
			{#if Object.values(kid.sizes).some(Boolean)}<SizesCard sizes={kid.sizes} row class="mt-3" />{/if}
		</div>
	{/each}
</div>

<button class="flex w-full items-center justify-center gap-2 rounded-[var(--radius-card)] border-2 border-dashed border-cocoa-700 py-6 text-sm font-bold text-fg-muted transition hover:border-mustard-400 hover:text-mustard-400" onclick={addKid}>
	<Icon name="plus" size={18} />Add a kid’s wish list
</button>

<Modal bind:open title="Edit {editing?.name ?? ''}">
	{#if editing}
		<form
			id="kid-form"
			method="POST"
			action="?/saveKid"
			class="space-y-5"
			use:enhance={() => async ({ update, result }) => {
				await update({ reset: false });
				if (result.type === 'success') open = false;
			}}
		>
			<input type="hidden" name="id" value={editing.id} />
			<label class="block"><span class="label">Name</span><input class="field" name="name" required maxlength="40" value={editing.name} /></label>
			<label class="block"><span class="label">Birthday</span><input class="field sm:max-w-56" type="date" name="birthday" value={editing.birthday ?? ''} /></label>
			<div>
				<span class="label">Sizes</span>
				<SizeFields sizes={editing.sizes} />
			</div>
			{#if form?.kidError}<p class="text-sm font-bold text-rust-300">{form.kidError}</p>{/if}
		</form>
		<div class="mt-8 rounded-[var(--radius-card)] bg-rust-500/10 p-4">
			<form method="POST" action="?/deleteKid" use:enhance={() => async ({ update }) => { await update(); open = false; }} class="flex items-center justify-between gap-4">
				<input type="hidden" name="id" value={editing.id} />
				<p class="text-sm text-fg-muted">Remove {editing.name} and all their lists and gifts.</p>
				{#if confirmRemove}
					<button class="btn-danger shrink-0">Yes, remove</button>
				{:else}
					<button type="button" class="btn-quiet shrink-0 text-rust-300" onclick={() => (confirmRemove = true)}>Remove</button>
				{/if}
			</form>
		</div>
	{/if}
	{#snippet footer()}
		<div class="flex justify-end gap-2">
			<button type="button" class="btn-quiet" onclick={() => (open = false)}>Cancel</button>
			<button form="kid-form" class="btn-primary">Save</button>
		</div>
	{/snippet}
</Modal>

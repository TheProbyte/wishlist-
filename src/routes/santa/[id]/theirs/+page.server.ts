import { error, fail } from '@sveltejs/kit';
import { couplesFor, exchangeFor } from '#lib/server/santa.ts';
import type { Actions, PageServerLoad } from './$types';

/**
 * The couple you drew: their ideas together. Picking one marks it, so the two of you don't both
 * buy it; they never see which.
 */
async function theirCouple(locals: App.Locals, id: string) {
	if (!locals.authEnabled) error(404, 'Secret Santa needs Google sign-in.');
	const x = await exchangeFor(locals.db, id, locals.user.id);
	if (!x) error(404, 'That Secret Santa isn’t one you’re in.');
	const { ours, theirs } = await couplesFor(locals.db, x.id, locals.user.id);
	if (!x.couples || !x.drawn_at || !theirs) error(404, 'Once names are drawn, the couple you have and their ideas together show here.');
	// Who you're giving with (you alone, if you're not paired).
	const us = ours ?? [locals.user.id];
	return { x, pair: theirs, us };
}

export const load: PageServerLoad = async ({ locals, params }) => {
	const { x, pair, us } = await theirCouple(locals, params.id);
	const [{ results: couple }, { results: ideas }] = await Promise.all([
		locals.db.prepare('SELECT id, name, avatar_url, sticker FROM users WHERE id IN (?, ?)').bind(pair[0], pair[1]).all<{ id: string; name: string; avatar_url: string | null; sticker: string | null }>(),
		locals.db
			.prepare(
				`SELECT i.id, i.title, i.url, i.image_url, i.price_cents, i.currency, i.store, i.note, i.claimed_by, u.name AS claimer
				 FROM couple_ideas i LEFT JOIN users u ON u.id = i.claimed_by
				 WHERE i.exchange_id = ? AND i.a = ? AND i.b = ? ORDER BY i.created_at`
			)
			.bind(x.id, pair[0], pair[1])
			.all<{ id: string; title: string; url: string | null; image_url: string | null; price_cents: number | null; currency: string | null; store: string | null; note: string | null; claimed_by: string | null; claimer: string | null }>()
	]);
	return {
		exchange: { id: x.id, name: x.name, budget_cents: x.budget_cents, currency: x.currency },
		couple,
		together: us.length > 1,
		ideas: ideas.map(({ claimed_by, claimer, ...i }) => ({ ...i, ours: !!claimed_by && us.includes(claimed_by), by: claimed_by === locals.user.id ? 'You' : (claimer?.split(' ')[0] ?? null) }))
	};
};

export const actions: Actions = {
	claim: async ({ request, locals, params }) => {
		const { x, pair } = await theirCouple(locals, params.id);
		const id = String((await request.formData()).get('id') ?? '');
		const r = await locals.db
			.prepare('UPDATE couple_ideas SET claimed_by = ? WHERE id = ? AND exchange_id = ? AND a = ? AND b = ? AND claimed_by IS NULL')
			.bind(locals.user.id, id, x.id, pair[0], pair[1])
			.run();
		if (!r.meta.changes) return fail(409, { error: 'That one’s already taken.' });
		return { claimed: id };
	},
	/** Either of you can let it go (you're shopping together). */
	unclaim: async ({ request, locals, params }) => {
		const { x, pair, us } = await theirCouple(locals, params.id);
		const id = String((await request.formData()).get('id') ?? '');
		await locals.db
			.prepare(`UPDATE couple_ideas SET claimed_by = NULL WHERE id = ? AND exchange_id = ? AND a = ? AND b = ? AND claimed_by IN (${us.map(() => '?').join(',')})`)
			.bind(id, x.id, pair[0], pair[1], ...us)
			.run();
		return { unclaimed: id };
	}
};

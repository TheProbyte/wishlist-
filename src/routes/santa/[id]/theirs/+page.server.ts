import { error, fail } from '@sveltejs/kit';
import { safeJson } from '#lib/server/db.ts';
import { claim, unclaim } from '#lib/server/giving.ts';
import { couplesFor, exchangeFor } from '#lib/server/santa.ts';
import type { Specific } from '#lib/types.ts';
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
		// Gifts from their own lists are the gifts themselves: as they are now, and taken if anyone
		// (on their lists or here) is getting them.
		locals.db
			.prepare(
				`SELECT c.id, c.item_id, COALESCE(g.title, c.title) AS title, COALESCE(g.url, c.url) AS url, COALESCE(g.image_url, c.image_url) AS image_url,
				        CASE WHEN g.id IS NULL THEN c.price_cents ELSE g.price_cents END AS price_cents, COALESCE(g.currency, c.currency) AS currency,
				        COALESCE(g.store, c.store) AS store, c.note, c.claimed_by, c.specifics AS own_specifics, COALESCE(g.rating, c.rating, 0) AS rating, u.name AS claimer,
				        COALESCE(k.name, o.name) AS from_list, g.quantity,
				        (SELECT COALESCE(SUM(x.quantity), 0) FROM claims x WHERE x.item_id = g.id) AS gift_claimed,
				        (SELECT COALESCE(SUM(y.amount_cents), 0) FROM contributions y WHERE y.item_id = g.id) AS gift_chipped,
				        (SELECT x.giver_user_id FROM claims x WHERE x.item_id = g.id AND x.giver_user_id IN (${us.map(() => '?').join(',')}) ORDER BY x.created_at LIMIT 1) AS gift_ours,
				        (SELECT x.giver_name FROM claims x WHERE x.item_id = g.id AND x.giver_user_id IN (${us.map(() => '?').join(',')}) ORDER BY x.created_at LIMIT 1) AS gift_ours_name
				 FROM couple_ideas c LEFT JOIN users u ON u.id = c.claimed_by
				 LEFT JOIN items g ON g.id = c.item_id LEFT JOIN lists l ON l.id = g.list_id
				 LEFT JOIN users o ON o.id = l.owner_id LEFT JOIN kids k ON k.id = l.kid_id
				 WHERE c.exchange_id = ? AND c.a = ? AND c.b = ? ORDER BY c.created_at`
			)
			.bind(...us, ...us, x.id, pair[0], pair[1])
			.all<{
				id: string; item_id: string | null; title: string; url: string | null; image_url: string | null; price_cents: number | null; currency: string | null; store: string | null; note: string | null;
				claimed_by: string | null; own_specifics: string | null; rating: number; claimer: string | null; from_list: string | null; quantity: number | null; gift_claimed: number; gift_chipped: number; gift_ours: string | null; gift_ours_name: string | null;
			}>()
	]);
	// Sizes and the like: what they wrote here, or for gifts from their lists, what's on the list.
	const linkedIds = ideas.map((i) => i.item_id).filter((v): v is string => !!v);
	const specs = linkedIds.length
		? (
				await locals.db
					.prepare(`SELECT item_id, label, value FROM item_specifics WHERE item_id IN (${linkedIds.map(() => '?').join(',')}) ORDER BY position`)
					.bind(...linkedIds)
					.all<{ item_id: string; label: string; value: string }>()
			).results
		: [];
	const first = (name: string | null) => name?.split(' ')[0] ?? null;
	return {
		exchange: { id: x.id, name: x.name, budget_cents: x.budget_cents, currency: x.currency },
		couple,
		together: us.length > 1,
		ideas: ideas.map((i) => {
			const base = { id: i.id, item_id: i.item_id, title: i.title, url: i.url, image_url: i.image_url, price_cents: i.price_cents, currency: i.currency, store: i.store, note: i.note, from_list: i.item_id ? i.from_list : null,
				rating: i.rating ?? 0,
				specifics: i.item_id ? specs.filter((s) => s.item_id === i.item_id).map(({ label, value }) => ({ label, value })) : safeJson<Specific[]>(i.own_specifics, []) };
			if (!i.item_id) return { ...base, ours: !!i.claimed_by && us.includes(i.claimed_by), mineToUndo: !!i.claimed_by && us.includes(i.claimed_by), by: i.claimed_by === locals.user.id ? 'You' : first(i.claimer), taken: false, chipping: false };
			// A gift from their list: yours if either of you is getting it; taken if someone else has it all.
			const ours = !!i.gift_ours;
			const covered = i.price_cents != null && i.gift_chipped > 0 && i.gift_chipped >= i.price_cents;
			return {
				...base,
				ours,
				// Only whoever claimed a gift can let it go (as on their lists).
				mineToUndo: i.gift_ours === locals.user.id,
				by: i.gift_ours === locals.user.id ? 'You' : first(i.gift_ours_name),
				taken: !ours && ((i.gift_claimed ?? 0) >= (i.quantity ?? 1) || covered),
				chipping: !ours && i.gift_chipped > 0 && !covered
			};
		})
	};
};

/** A gift from their own list, on this couple's list: claimed like any of their gifts. */
const linkedGift = (locals: App.Locals, x: { id: string }, pair: [string, string]) => (itemId: string) =>
	locals.db
		.prepare(
			`SELECT g.id, g.quantity, g.price_cents, l.owner_id FROM items g JOIN lists l ON l.id = g.list_id
			 JOIN couple_ideas c ON c.item_id = g.id AND c.exchange_id = ? AND c.a = ? AND c.b = ? WHERE g.id = ?`
		)
		.bind(x.id, pair[0], pair[1], itemId)
		.first<{ id: string; quantity: number; owner_id: string; price_cents: number | null }>();

export const actions: Actions = {
	claimGift: async ({ request, locals, params, cookies }) => {
		const { x, pair } = await theirCouple(locals, params.id);
		return claim(locals.db, request, cookies, locals.user, linkedGift(locals, x, pair));
	},
	unclaimGift: async ({ request, locals, params, cookies }) => {
		const { x, pair } = await theirCouple(locals, params.id);
		return unclaim(locals.db, request, cookies, locals.user, linkedGift(locals, x, pair));
	},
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

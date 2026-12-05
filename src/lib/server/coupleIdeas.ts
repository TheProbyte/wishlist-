import { error, fail } from '@sveltejs/kit';
import { newId } from '#lib/server/db.ts';
import { normaliseUrl } from '#lib/server/importer.ts';
import { couplesFor, exchangeFor } from '#lib/server/santa.ts';
import type { ItemInput } from '#lib/server/items.ts';

/**
 * A couple's shared list in a couples Secret Santa ("ideas for you two"). Used by its own page and
 * by the add page, where the bookmark and share menu can send gifts straight onto it.
 */

export const MAX_IDEAS = 100;

/** You and your partner in a couples Secret Santa: the exchange and the pair, sorted [a, b]. */
export async function ourCouple(locals: App.Locals, id: string) {
	if (!locals.authEnabled) error(404, 'Secret Santa needs Google sign-in.');
	const x = await exchangeFor(locals.db, id, locals.user.id);
	if (!x) error(404, 'That Secret Santa isn’t one you’re in.');
	const { ours } = await couplesFor(locals.db, x.id, locals.user.id);
	if (!x.couples || !ours) error(404, 'Ideas together are for couples in a couples Secret Santa. Ask the organiser to pair you up.');
	return { x, pair: ours };
}

/** Your shared lists you can add to now: couples Secret Santas you're paired in that haven't been and gone. */
export async function mySharedLists(locals: App.Locals) {
	if (!locals.authEnabled) return [];
	const { results } = await locals.db
		.prepare(
			`SELECT e.id, e.name, p.name AS partner
			 FROM exchange_members me JOIN exchanges e ON e.id = me.exchange_id JOIN users p ON p.id = me.partner_id
			 JOIN exchange_members them ON them.exchange_id = e.id AND them.user_id = me.partner_id AND them.partner_id = me.user_id
			 WHERE me.user_id = ? AND e.couples = 1 AND (e.exchange_date IS NULL OR e.exchange_date >= date('now', '-1 day'))
			 ORDER BY COALESCE(e.exchange_date, '9999-12-31'), e.created_at`
		)
		.bind(locals.user.id)
		.all<{ id: string; name: string; partner: string }>();
	return results.map((r) => ({ id: r.id, santa: r.name, partner: r.partner.split(' ')[0] }));
}

type Couple = Awaited<ReturnType<typeof ourCouple>>;

/** A new idea, or changes to one, from the gift editor. Gifts from someone's own list are changed there. */
export async function saveCoupleIdea(locals: App.Locals, { x, pair }: Couple, item: ItemInput) {
	const fields = [item.title, item.url, item.image_url, item.price_cents, item.currency, item.store, item.category_id, item.rating, item.quantity, item.note, item.description, item.specifics.length ? JSON.stringify(item.specifics) : null];
	if (item.id) {
		const r = await locals.db
			.prepare(
				`UPDATE couple_ideas SET title = ?, url = ?, image_url = ?, price_cents = ?, currency = ?, store = ?, category_id = ?, rating = ?, quantity = ?, note = ?, description = ?, specifics = ?
				 WHERE id = ? AND exchange_id = ? AND a = ? AND b = ? AND item_id IS NULL`
			)
			.bind(...fields, item.id, x.id, pair[0], pair[1])
			.run();
		if (!r.meta.changes) return fail(404, { error: 'That idea isn’t here any more.' });
		return { saved: item.id };
	}
	const count = await locals.db.prepare('SELECT COUNT(*) AS n FROM couple_ideas WHERE exchange_id = ? AND a = ? AND b = ?').bind(x.id, pair[0], pair[1]).first<{ n: number }>();
	if ((count?.n ?? 0) >= MAX_IDEAS) return fail(400, { error: 'That’s plenty of ideas! Remove one to add another.' });
	const id = newId('cid');
	await locals.db
		.prepare(
			`INSERT INTO couple_ideas (title, url, image_url, price_cents, currency, store, category_id, rating, quantity, note, description, specifics, id, exchange_id, a, b, added_by)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
		)
		.bind(...fields, id, x.id, pair[0], pair[1], locals.user.id)
		.run();
	return { saved: id };
}

/** Gifts picked from a wish list or registry. Ones already on the list (same link or name) aren't added twice. */
export async function addCoupleIdeas(locals: App.Locals, { x, pair }: Couple, picked: unknown) {
	const gifts = (Array.isArray(picked) ? picked : [])
		.filter((g): g is Record<string, unknown> => !!g && typeof g === 'object' && typeof g.title === 'string' && !!g.title.trim())
		.slice(0, MAX_IDEAS)
		.map((g) => ({
			title: String(g.title).trim().slice(0, 200),
			url: typeof g.url === 'string' && normaliseUrl(g.url) ? g.url.slice(0, 2000) : null,
			image_url: typeof g.image_url === 'string' && /^https:\/\//.test(g.image_url) ? g.image_url.slice(0, 2000) : null,
			price_cents: typeof g.price_cents === 'number' && Number.isFinite(g.price_cents) ? Math.max(0, Math.round(g.price_cents)) : null,
			currency: typeof g.currency === 'string' && /^[A-Z]{3}$/.test(g.currency) ? g.currency : null,
			store: typeof g.store === 'string' ? g.store.slice(0, 60) : null
		}));
	if (!gifts.length) return fail(400, { error: 'Pick a gift or two first.' });
	const { results: have } = await locals.db.prepare('SELECT title, url FROM couple_ideas WHERE exchange_id = ? AND a = ? AND b = ?').bind(x.id, pair[0], pair[1]).all<{ title: string; url: string | null }>();
	const seen = new Set(have.flatMap((h) => [h.url, h.title.toLowerCase()]).filter(Boolean));
	const adding = gifts.filter((g) => !seen.has(g.title.toLowerCase()) && !(g.url && seen.has(g.url))).slice(0, Math.max(0, MAX_IDEAS - have.length));
	if (adding.length)
		await locals.db.batch(
			adding.map((g) =>
				locals.db
					.prepare(
						`INSERT INTO couple_ideas (id, exchange_id, a, b, title, url, image_url, price_cents, currency, store, added_by)
						 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
					)
					.bind(newId('cid'), x.id, pair[0], pair[1], g.title, g.url, g.image_url, g.price_cents, g.currency ?? (g.price_cents != null ? 'USD' : null), g.store, locals.user.id)
			)
		);
	return { addedMany: adding.length, skipped: gifts.length - adding.length, notice: adding.length < gifts.length ? 'Some were already on here (or that’s plenty of ideas), so they weren’t added twice.' : null };
}

import { error, fail } from '@sveltejs/kit';
import { getCategories, newId, safeJson } from '#lib/server/db.ts';
import { readItemForm } from '#lib/server/items.ts';
import type { Item, Specific } from '#lib/types.ts';
import { importAmazonWishlist, importElfsterList, importProduct, importWithHint, isAmazonWishlist, isElfsterList, normaliseUrl, parsePrice, resolveShortLink } from '#lib/server/importer.ts';
import { couplesFor, exchangeFor } from '#lib/server/santa.ts';
import type { Actions, PageServerLoad } from './$types';

/**
 * Ideas for the two of you, in a couples Secret Santa: things to enjoy together, for the house,
 * for the kids. Either of you can add to it. Only the couple who drew you sees it, and you never
 * see which of these they're getting.
 */
async function ourCouple(locals: App.Locals, id: string) {
	if (!locals.authEnabled) error(404, 'Secret Santa needs Google sign-in.');
	const x = await exchangeFor(locals.db, id, locals.user.id);
	if (!x) error(404, 'That Secret Santa isn’t one you’re in.');
	const { ours } = await couplesFor(locals.db, x.id, locals.user.id);
	if (!x.couples || !ours) error(404, 'Ideas together are for couples in a couples Secret Santa. Ask the organiser to pair you up.');
	return { x, pair: ours };
}

const MAX_IDEAS = 100;
const price = (v: FormDataEntryValue | null) => {
	const p = parsePrice(String(v ?? '').trim());
	return p ? { cents: p.cents, currency: p.currency ?? 'USD' } : null;
};
const text = (v: FormDataEntryValue | null, max: number) => String(v ?? '').trim().slice(0, max) || null;

export const load: PageServerLoad = async ({ locals, params }) => {
	const { x, pair } = await ourCouple(locals, params.id);
	const partnerId = pair[0] === locals.user.id ? pair[1] : pair[0];
	const [partner, { results: rows }, { results: mine }, categories] = await Promise.all([
		locals.db.prepare('SELECT id, name, avatar_url, sticker FROM users WHERE id = ?').bind(partnerId).first<{ id: string; name: string; avatar_url: string | null; sticker: string | null }>(),
		// Never who's getting them, here or for gifts from your lists: that's only for the couple who
		// drew you. Gifts from your lists show as they are on the list now.
		locals.db
			.prepare(
				`SELECT c.id, c.item_id, c.created_at, c.note, c.specifics AS own_specifics,
				        COALESCE(g.title, c.title) AS title, COALESCE(g.url, c.url) AS url, COALESCE(g.image_url, c.image_url) AS image_url,
				        CASE WHEN g.id IS NULL THEN c.price_cents ELSE g.price_cents END AS price_cents, COALESCE(g.currency, c.currency) AS currency,
				        COALESCE(g.store, c.store) AS store, COALESCE(g.description, c.description) AS description,
				        CASE WHEN g.id IS NULL THEN c.category_id ELSE g.category_id END AS category_id,
				        COALESCE(g.rating, c.rating, 0) AS rating, COALESCE(g.quantity, c.quantity, 1) AS quantity,
				        g.list_id AS gift_list, l.owner_id AS gift_owner, u.name AS added_by, COALESCE(k.name, o.name) AS from_list
				 FROM couple_ideas c LEFT JOIN users u ON u.id = c.added_by
				 LEFT JOIN items g ON g.id = c.item_id LEFT JOIN lists l ON l.id = g.list_id
				 LEFT JOIN users o ON o.id = l.owner_id LEFT JOIN kids k ON k.id = l.kid_id
				 WHERE c.exchange_id = ? AND c.a = ? AND c.b = ? ORDER BY c.created_at`
			)
			.bind(x.id, pair[0], pair[1])
			.all<{
				id: string; item_id: string | null; created_at: number; note: string | null; own_specifics: string | null; title: string; url: string | null; image_url: string | null;
				price_cents: number | null; currency: string | null; store: string | null; description: string | null; category_id: string | null; rating: number; quantity: number;
				gift_list: string | null; gift_owner: string | null; added_by: string | null; from_list: string | null;
			}>(),
		// Your own gifts (and your kids'), to add from: just what they are, never who's getting them.
		locals.db
			.prepare(
				`SELECT g.id, g.title, g.image_url, g.price_cents, g.currency, k.name AS kid
				 FROM items g JOIN lists l ON l.id = g.list_id AND l.kind = 'master' AND l.owner_id = ? LEFT JOIN kids k ON k.id = l.kid_id
				 ORDER BY l.kid_id IS NOT NULL, k.created_at, g.rank, g.created_at`
			)
			.bind(locals.user.id)
			.all<{ id: string; title: string; image_url: string | null; price_cents: number | null; currency: string | null; kid: string | null }>(),
		getCategories(locals.db, locals.user.id)
	]);
	// Details of gifts from your lists come from the list.
	const linkedIds = rows.map((r) => r.item_id).filter((v): v is string => !!v);
	const specs = linkedIds.length
		? (
				await locals.db
					.prepare(`SELECT item_id, label, value FROM item_specifics WHERE item_id IN (${linkedIds.map(() => '?').join(',')}) ORDER BY position`)
					.bind(...linkedIds)
					.all<{ item_id: string; label: string; value: string }>()
			).results
		: [];
	const ideas = rows.map((r, i) => ({
		id: r.id,
		list_id: 'couple',
		category_id: r.category_id,
		url: r.url,
		store: r.store,
		title: r.title,
		description: r.description,
		image_url: r.image_url,
		price_cents: r.price_cents,
		currency: r.currency,
		availability: null,
		rank: i,
		rating: r.rating ?? 0,
		quantity: r.quantity ?? 1,
		note: r.note,
		last_checked: null,
		prev_price_cents: null,
		price_dropped_at: null,
		created_at: r.created_at,
		updated_at: r.created_at,
		specifics: r.item_id ? specs.filter((s) => s.item_id === r.item_id).map(({ label, value }) => ({ label, value })) : safeJson<Specific[]>(r.own_specifics, []),
		lists: [],
		// From someone's own list: changed there (yours open straight in your list's editor).
		item_id: r.item_id,
		from_list: r.item_id ? r.from_list : null,
		edit_href: r.item_id && r.gift_owner === locals.user.id && r.gift_list ? `/lists/${r.gift_list}?open=gift:${r.item_id}` : null,
		added_by: r.added_by
	})) satisfies (Item & Record<string, unknown>)[];
	const linked = new Set(ideas.map((i) => i.item_id).filter(Boolean));
	return {
		exchange: { id: x.id, name: x.name, budget_cents: x.budget_cents, currency: x.currency, drawn: !!x.drawn_at },
		partner,
		ideas,
		categories,
		mine: mine.map((g) => ({ ...g, added: linked.has(g.id) }))
	};
};

/** A pasted wish list or registry: read its gifts and hand them back to pick from. */
async function listToPick(link: URL, exchangeId: string, pair: [string, string], db: D1Database) {
	const elfster = isElfsterList(link);
	const { items, blocked } = elfster ? await importElfsterList(link.toString()) : await importAmazonWishlist(link.toString());
	if (!items.length)
		return fail(400, {
			error: elfster
				? 'Couldn’t find any gifts on that Elfster list. Check it has gifts on it and is set to Public.'
				: blocked
					? 'Amazon wouldn’t show that list to our server. Add it to your own wish list with the “Add to The Giver” bookmark (it reads the list on your screen), then use Add from your list here.'
					: 'Couldn’t find any gifts on that list. If it’s set to Public, Amazon is probably hiding it from servers: add it to your own list with the bookmark, then use Add from your list here.'
		});
	const read = await Promise.all(items.slice(0, MAX_IDEAS).map((h) => importWithHint(h, false)));
	const { results: have } = await db.prepare('SELECT title, url FROM couple_ideas WHERE exchange_id = ? AND a = ? AND b = ?').bind(exchangeId, pair[0], pair[1]).all<{ title: string; url: string | null }>();
	const seen = new Set(have.flatMap((h) => [h.url, h.title.toLowerCase()]).filter(Boolean));
	return {
		foundFrom: elfster ? 'Elfster' : 'Amazon',
		found: read
			.filter((r) => r.title)
			.map((r) => ({
				title: r.title!,
				url: r.url || null,
				image_url: r.image_url,
				price_cents: r.price_cents,
				currency: r.currency,
				store: r.store,
				already: seen.has(r.title!.toLowerCase()) || (!!r.url && seen.has(r.url))
			}))
	};
}

export const actions: Actions = {
	/** A link (read like any gift: name, photo, price) or just an idea in words. */
	add: async ({ request, locals, params }) => {
		const { x, pair } = await ourCouple(locals, params.id);
		const form = await request.formData();
		const what = String(form.get('what') ?? '').trim();
		if (!what) return fail(400, { error: 'Paste a link or write an idea.' });
		const count = await locals.db.prepare('SELECT COUNT(*) AS n FROM couple_ideas WHERE exchange_id = ? AND a = ? AND b = ?').bind(x.id, pair[0], pair[1]).first<{ n: number }>();
		if ((count?.n ?? 0) >= MAX_IDEAS) return fail(400, { error: 'That’s plenty of ideas! Remove one to add another.' });
		// Short links from the Amazon app (a.co/…) only show what they are once followed.
		const link = /^https?:\/\//i.test(what) || /^www\./i.test(what) ? normaliseUrl(await resolveShortLink(what.slice(0, 2000))) : null;
		// A whole wish list or registry (Amazon or Elfster): offer its gifts to pick from.
		if (link && (isAmazonWishlist(link) || isElfsterList(link))) return listToPick(link, x.id, pair, locals.db);
		const read = link ? await importProduct(link.toString()) : null;
		const title = (read?.title ?? (link ? null : what))?.slice(0, 200);
		if (!title) return fail(400, { error: 'Couldn’t read that link. Type what it is instead, or add it with a name.' });
		const own = price(form.get('price'));
		await locals.db
			.prepare(
				`INSERT INTO couple_ideas (id, exchange_id, a, b, title, url, image_url, price_cents, currency, store, note, added_by)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
			)
			.bind(
				newId('cid'), x.id, pair[0], pair[1], title,
				read?.url ?? null, read?.image_url ?? null,
				own?.cents ?? read?.price_cents ?? null, own?.currency ?? read?.currency ?? null,
				read?.store ?? null, text(form.get('note'), 300), locals.user.id
			)
			.run();
		return { added: true, notice: read && !read.ok ? 'Added. The shop didn’t share everything, so tap it to fill in the price.' : null };
	},
	/** From the gift editor (the same one as your own lists): a new idea, or changes to one. */
	saveItem: async ({ request, locals, params }) => {
		const { x, pair } = await ourCouple(locals, params.id);
		const { item, error: problem } = readItemForm(await request.formData());
		if (!item) return fail(400, { error: problem ?? 'Couldn’t save that.' });
		const fields = [item.title, item.url, item.image_url, item.price_cents, item.currency, item.store, item.category_id, item.rating, item.quantity, item.note, item.description, item.specifics.length ? JSON.stringify(item.specifics) : null];
		if (item.id) {
			// Gifts from someone's own list are changed on that list, not here.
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
	},
	rate: async ({ request, locals, params }) => {
		const { x, pair } = await ourCouple(locals, params.id);
		const form = await request.formData();
		const rating = Math.max(0, Math.min(5, Number(form.get('rating')) || 0));
		await locals.db.prepare('UPDATE couple_ideas SET rating = ? WHERE id = ? AND exchange_id = ? AND a = ? AND b = ? AND item_id IS NULL').bind(rating, String(form.get('id')), x.id, pair[0], pair[1]).run();
		return { rated: true };
	},
	/** The gifts picked from a wish list or registry that was pasted in. */
	addMany: async ({ request, locals, params }) => {
		const { x, pair } = await ourCouple(locals, params.id);
		let picked: unknown;
		try {
			picked = JSON.parse(String((await request.formData()).get('items') ?? '[]'));
		} catch {
			picked = [];
		}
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
		return { addedMany: adding.length, notice: adding.length < gifts.length ? 'Some were already on here (or that’s plenty of ideas), so they weren’t added twice.' : null };
	},
	/** Gifts from your own wish list (or your kids'), linked so they're taken in both places at once. */
	addFromList: async ({ request, locals, params }) => {
		const { x, pair } = await ourCouple(locals, params.id);
		const ids = [...new Set((await request.formData()).getAll('ids').map(String))].slice(0, MAX_IDEAS);
		if (!ids.length) return fail(400, { error: 'Pick a gift or two first.' });
		const [{ results: gifts }, count] = await Promise.all([
			locals.db
				.prepare(
					`SELECT g.id, g.title, g.url, g.image_url, g.price_cents, g.currency, g.store FROM items g
					 JOIN lists l ON l.id = g.list_id AND l.kind = 'master' AND l.owner_id = ?
					 WHERE g.id IN (${ids.map(() => '?').join(',')})
					   AND g.id NOT IN (SELECT item_id FROM couple_ideas WHERE exchange_id = ? AND a = ? AND b = ? AND item_id IS NOT NULL)`
				)
				.bind(locals.user.id, ...ids, x.id, pair[0], pair[1])
				.all<{ id: string; title: string; url: string | null; image_url: string | null; price_cents: number | null; currency: string | null; store: string | null }>(),
			locals.db.prepare('SELECT COUNT(*) AS n FROM couple_ideas WHERE exchange_id = ? AND a = ? AND b = ?').bind(x.id, pair[0], pair[1]).first<{ n: number }>()
		]);
		const room = Math.max(0, MAX_IDEAS - (count?.n ?? 0));
		const adding = gifts.slice(0, room);
		if (adding.length)
			await locals.db.batch(
				adding.map((g) =>
					locals.db
						.prepare(
							`INSERT INTO couple_ideas (id, exchange_id, a, b, title, url, image_url, price_cents, currency, store, added_by, item_id)
							 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
						)
						.bind(newId('cid'), x.id, pair[0], pair[1], g.title, g.url, g.image_url, g.price_cents, g.currency, g.store, locals.user.id, g.id)
				)
			);
		return { addedFromList: adding.length, notice: adding.length < gifts.length ? 'That’s plenty of ideas! Some weren’t added.' : null };
	},
	save: async ({ request, locals, params }) => {
		const { x, pair } = await ourCouple(locals, params.id);
		const form = await request.formData();
		const id = String(form.get('id'));
		const linked = await locals.db.prepare('SELECT item_id FROM couple_ideas WHERE id = ? AND exchange_id = ? AND a = ? AND b = ?').bind(id, x.id, pair[0], pair[1]).first<{ item_id: string | null }>();
		if (linked?.item_id) {
			// From a wish list: its name, price and link are the list's; the note is yours.
			await locals.db.prepare('UPDATE couple_ideas SET note = ? WHERE id = ? AND exchange_id = ? AND a = ? AND b = ?').bind(text(form.get('note'), 300), id, x.id, pair[0], pair[1]).run();
			return { saved: true };
		}
		const title = text(form.get('title'), 200);
		if (!title) return fail(400, { error: 'Give it a name.' });
		const p = price(form.get('price'));
		const url = text(form.get('url'), 2000);
		await locals.db
			.prepare('UPDATE couple_ideas SET title = ?, price_cents = ?, currency = ?, note = ?, url = ? WHERE id = ? AND exchange_id = ? AND a = ? AND b = ?')
			.bind(title, p?.cents ?? null, p?.currency ?? null, text(form.get('note'), 300), url && normaliseUrl(url) ? url : null, id, x.id, pair[0], pair[1])
			.run();
		return { saved: true };
	},
	/** One idea or several (`id`, or `ids` from selecting). Gifts from your own lists only come off
	 *  this list: the gift itself, and anyone getting it, stay as they are. */
	remove: async ({ request, locals, params }) => {
		const { x, pair } = await ourCouple(locals, params.id);
		const form = await request.formData();
		const ids = [...new Set([...form.getAll('ids'), ...form.getAll('id')].map(String).filter(Boolean))].slice(0, 200);
		if (!ids.length) return fail(400, { error: 'Nothing to delete.' });
		await locals.db.batch(ids.map((id) => locals.db.prepare('DELETE FROM couple_ideas WHERE id = ? AND exchange_id = ? AND a = ? AND b = ?').bind(id, x.id, pair[0], pair[1])));
		return { removed: ids };
	}
};

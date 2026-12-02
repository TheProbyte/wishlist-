import { error, fail } from '@sveltejs/kit';
import { newId } from '#lib/server/db.ts';
import { importProduct, normaliseUrl, parsePrice } from '#lib/server/importer.ts';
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
	const [partner, { results: ideas }] = await Promise.all([
		locals.db.prepare('SELECT id, name, avatar_url, sticker FROM users WHERE id = ?').bind(partnerId).first<{ id: string; name: string; avatar_url: string | null; sticker: string | null }>(),
		// Never who's getting them: that's only for the couple who drew you.
		locals.db
			.prepare(
				`SELECT i.id, i.title, i.url, i.image_url, i.price_cents, i.currency, i.store, i.note, u.name AS added_by
				 FROM couple_ideas i LEFT JOIN users u ON u.id = i.added_by
				 WHERE i.exchange_id = ? AND i.a = ? AND i.b = ? ORDER BY i.created_at`
			)
			.bind(x.id, pair[0], pair[1])
			.all<{ id: string; title: string; url: string | null; image_url: string | null; price_cents: number | null; currency: string | null; store: string | null; note: string | null; added_by: string | null }>()
	]);
	return {
		exchange: { id: x.id, name: x.name, budget_cents: x.budget_cents, currency: x.currency, drawn: !!x.drawn_at },
		partner,
		ideas
	};
};

export const actions: Actions = {
	/** A link (read like any gift: name, photo, price) or just an idea in words. */
	add: async ({ request, locals, params }) => {
		const { x, pair } = await ourCouple(locals, params.id);
		const form = await request.formData();
		const what = String(form.get('what') ?? '').trim();
		if (!what) return fail(400, { error: 'Paste a link or write an idea.' });
		const count = await locals.db.prepare('SELECT COUNT(*) AS n FROM couple_ideas WHERE exchange_id = ? AND a = ? AND b = ?').bind(x.id, pair[0], pair[1]).first<{ n: number }>();
		if ((count?.n ?? 0) >= MAX_IDEAS) return fail(400, { error: 'That’s plenty of ideas! Remove one to add another.' });
		const link = /^https?:\/\//i.test(what) || /^www\./i.test(what) ? normaliseUrl(what) : null;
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
	save: async ({ request, locals, params }) => {
		const { x, pair } = await ourCouple(locals, params.id);
		const form = await request.formData();
		const title = text(form.get('title'), 200);
		if (!title) return fail(400, { error: 'Give it a name.' });
		const p = price(form.get('price'));
		const url = text(form.get('url'), 2000);
		await locals.db
			.prepare('UPDATE couple_ideas SET title = ?, price_cents = ?, currency = ?, note = ?, url = ? WHERE id = ? AND exchange_id = ? AND a = ? AND b = ?')
			.bind(title, p?.cents ?? null, p?.currency ?? null, text(form.get('note'), 300), url && normaliseUrl(url) ? url : null, String(form.get('id')), x.id, pair[0], pair[1])
			.run();
		return { saved: true };
	},
	remove: async ({ request, locals, params }) => {
		const { x, pair } = await ourCouple(locals, params.id);
		const id = String((await request.formData()).get('id') ?? '');
		await locals.db.prepare('DELETE FROM couple_ideas WHERE id = ? AND exchange_id = ? AND a = ? AND b = ?').bind(id, x.id, pair[0], pair[1]).run();
		return { removed: id };
	}
};

import { error, fail, redirect } from '@sveltejs/kit';
import { couplesFor, drawUnits, exchangeFor, unitsOf } from '#lib/server/santa.ts';
import { autoPair } from '#lib/server/partners.ts';
import { later, notify } from '#lib/server/push.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params }) => {
	if (!locals.authEnabled) error(404, 'Secret Santa needs Google sign-in.');
	const x = await exchangeFor(locals.db, params.id, locals.user.id);
	if (!x) error(404, 'That Secret Santa isn’t one you’re in.');
	const organiser = x.owner_id === locals.user.id;
	const [{ results: members }, recipient, apart, pairs, ideaCounts] = await Promise.all([
		// Who's in. The organiser also sees who's opened their slip and who has ideas on their
		// wish list (never who has whom).
		locals.db
			.prepare(
				`SELECT u.id, u.name, u.avatar_url, u.sticker, m.seen_at, m.partner_id,
				        (SELECT COUNT(*) FROM items i WHERE i.list_id = 'mst_' || u.id) AS gift_count
				 FROM exchange_members m JOIN users u ON u.id = m.user_id WHERE m.exchange_id = ? ORDER BY m.joined_at`
			)
			.bind(x.id)
			.all<{ id: string; name: string; avatar_url: string | null; sticker: string | null; seen_at: number | null; partner_id: string | null; gift_count: number }>(),
		// Only ever your own match (in couples, the couple): nobody, not even the organiser, sees the others.
		x.recipient_id
			? locals.db
					.prepare(
						`SELECT u.id, u.name, u.avatar_url, u.sticker FROM users u WHERE u.id = ?1
						 UNION ALL
						 SELECT u.id, u.name, u.avatar_url, u.sticker FROM exchange_members r JOIN users u ON u.id = r.partner_id
						 WHERE ?2 = 1 AND r.exchange_id = ?3 AND r.user_id = ?1
						   AND EXISTS (SELECT 1 FROM exchange_members p WHERE p.exchange_id = ?3 AND p.user_id = r.partner_id AND p.partner_id = ?1)`
					)
					.bind(x.recipient_id, x.couples ? 1 : 0, x.id)
					.all<{ id: string; name: string; avatar_url: string | null; sticker: string | null }>()
			: null,
		organiser ? locals.db.prepare('SELECT a, b FROM exchange_apart WHERE exchange_id = ?').bind(x.id).all<{ a: string; b: string }>() : null,
		// Couples: you two, and the couple you drew (their ideas together are kept per couple).
		x.couples ? couplesFor(locals.db, x.id, locals.user.id) : null,
		x.couples ? locals.db.prepare('SELECT a, b, COUNT(*) AS n FROM couple_ideas WHERE exchange_id = ? GROUP BY a, b').bind(x.id).all<{ a: string; b: string; n: number }>() : null
	]);
	const ideasFor = (pair: [string, string] | null | undefined) => (pair ? (ideaCounts?.results.find((c) => c.a === pair[0] && c.b === pair[1])?.n ?? 0) : null);
	// Couples are only couples both ways round (and while both are in).
	const ids = new Set(members.map((m) => m.id));
	const partnerOf = (m: { id: string; partner_id: string | null }) =>
		m.partner_id && ids.has(m.partner_id) && members.find((o) => o.id === m.partner_id)?.partner_id === m.id ? m.partner_id : null;
	const couples = !!x.couples;
	return {
		exchange: { id: x.id, name: x.name, budget_cents: x.budget_cents, currency: x.currency, exchange_date: x.exchange_date, drawn: !!x.drawn_at, invite_token: x.invite_token, couples },
		isOrganiser: organiser,
		members: members.map((m) => ({ id: m.id, name: m.name, avatar_url: m.avatar_url, sticker: m.sticker, partner: couples ? partnerOf(m) : null, ...(organiser ? { seen: !!m.seen_at, gifts: m.gift_count } : {}) })),
		// How many draw: couples count once.
		units: unitsOf(members.map((m) => ({ user_id: m.id, partner_id: m.partner_id })), couples).length,
		apart: apart?.results ?? [],
		// Who you're giving to: one person, or a couple.
		recipients: recipient?.results ?? [],
		// How many ideas together: yours (to add to) and the couple you drew's (to pick from).
		ideas: { ours: ideasFor(pairs?.ours), theirs: ideasFor(pairs?.theirs) },
		// In couples, who you're giving with.
		partner: couples ? (members.find((m) => m.id === partnerOf(members.find((o) => o.id === locals.user.id) ?? { id: '', partner_id: null })) ?? null) : null
	};
};

async function organiser(locals: App.Locals, id: string) {
	const x = await exchangeFor(locals.db, id, locals.user.id);
	if (!x || x.owner_id !== locals.user.id) error(403, 'Only the organiser can do that.');
	return x;
}

export const actions: Actions = {
	draw: async ({ locals, params }) => {
		const x = await organiser(locals, params.id);
		const { results } = await locals.db.prepare('SELECT user_id, partner_id FROM exchange_members WHERE exchange_id = ?').bind(x.id).all<{ user_id: string; partner_id: string | null }>();
		// In couples, each couple draws (and is drawn) as one.
		const units = unitsOf(results, !!x.couples);
		if (units.length < 3) return fail(400, { error: x.couples ? 'You need at least 3 couples to draw names.' : 'You need at least 3 people to draw names.' });
		const { results: apart } = await locals.db.prepare('SELECT a, b FROM exchange_apart WHERE exchange_id = ?').bind(x.id).all<{ a: string; b: string }>();
		const pairs = drawUnits(
			units,
			Math.random,
			apart.map((p) => [p.a, p.b] as [string, string])
		);
		if (!pairs) return fail(400, { error: 'With those people kept apart, there’s no way to draw names. Let one pair go and try again.' });
		await locals.db.batch([
			locals.db.prepare('UPDATE exchange_members SET seen_at = NULL WHERE exchange_id = ?').bind(x.id),
			...[...pairs].map(([giver, receiver]) => locals.db.prepare('UPDATE exchange_members SET recipient_id = ? WHERE exchange_id = ? AND user_id = ?').bind(receiver, x.id, giver)),
			locals.db.prepare('UPDATE exchanges SET drawn_at = unixepoch() WHERE id = ?').bind(x.id)
		]);
		// Everyone else hears that it's time to open their slip.
		later(
			Promise.all(
				results
					.filter((r) => r.user_id !== locals.user.id)
					.map((r) =>
						notify(locals.db, r.user_id, { title: `Names are drawn for ${x.name}`, body: x.couples ? 'Open your slip to see which couple you two have. Shh!' : 'Open your slip to see who you’ve got. Shh!', url: `/santa/${x.id}`, tag: `santa-${x.id}` }, { kind: 'drawn', ref: `${x.id}|${Date.now()}` })
					)
			)
		);
		return { drawn: true };
	},
	remove: async ({ request, locals, params }) => {
		const x = await organiser(locals, params.id);
		if (x.drawn_at) return fail(400, { error: 'Names are already drawn.' });
		const who = String((await request.formData()).get('user') ?? '');
		if (who === x.owner_id) return fail(400, { error: 'The organiser stays in.' });
		await locals.db.batch([
			locals.db.prepare('DELETE FROM exchange_members WHERE exchange_id = ? AND user_id = ?').bind(x.id, who),
			locals.db.prepare('UPDATE exchange_members SET partner_id = NULL WHERE exchange_id = ? AND partner_id = ?').bind(x.id, who)
		]);
		return { removed: who };
	},
	leave: async ({ locals, params }) => {
		const x = await exchangeFor(locals.db, params.id, locals.user.id);
		if (!x) error(404, 'Not found');
		if (x.owner_id === locals.user.id) return fail(400, { error: 'You’re the organiser: delete it instead.' });
		if (x.drawn_at) return fail(400, { error: 'Names are already drawn, so leaving would leave someone without a giver. Ask the organiser to reopen it first.' });
		await locals.db.batch([
			locals.db.prepare('DELETE FROM exchange_members WHERE exchange_id = ? AND user_id = ?').bind(x.id, locals.user.id),
			locals.db.prepare('UPDATE exchange_members SET partner_id = NULL WHERE exchange_id = ? AND partner_id = ?').bind(x.id, locals.user.id)
		]);
		redirect(303, '/people');
	},
	/** The organiser can delete it at any time, drawn or not: everyone's match goes with it. */
	delete: async ({ locals, params }) => {
		const x = await organiser(locals, params.id);
		await locals.db.batch([
			locals.db.prepare('DELETE FROM exchange_members WHERE exchange_id = ?').bind(x.id),
			locals.db.prepare('DELETE FROM exchanges WHERE id = ?').bind(x.id)
		]);
		redirect(303, '/people');
	},
	/** Keep two people from drawing each other. */
	apart: async ({ request, locals, params }) => {
		const x = await organiser(locals, params.id);
		if (x.drawn_at) return fail(400, { error: 'Names are already drawn.' });
		const form = await request.formData();
		const [a, b] = [String(form.get('a') ?? ''), String(form.get('b') ?? '')].sort();
		if (!a || !b || a === b) return fail(400, { error: 'Pick two different people.' });
		await locals.db.prepare('INSERT OR IGNORE INTO exchange_apart (exchange_id, a, b) VALUES (?, ?, ?)').bind(x.id, a, b).run();
		return { apart: true };
	},
	together: async ({ request, locals, params }) => {
		const x = await organiser(locals, params.id);
		const form = await request.formData();
		await locals.db.prepare('DELETE FROM exchange_apart WHERE exchange_id = ? AND a = ? AND b = ?').bind(x.id, String(form.get('a')), String(form.get('b'))).run();
		return { together: true };
	},
	/** Couples give to couples: each couple draws another couple, and shares one slip. */
	couples: async ({ request, locals, params }) => {
		const x = await organiser(locals, params.id);
		if (x.drawn_at) return fail(400, { error: 'Names are already drawn. Reopen it first.' });
		const on = (await request.formData()).get('on') === '1';
		await locals.db.prepare('UPDATE exchanges SET couples = ? WHERE id = ?').bind(on ? 1 : 0, x.id).run();
		// Partners linked on their Family pages pair up by themselves.
		if (on) await autoPair(locals.db, x.id);
		return { couples: on };
	},
	/** Pair two people up as a couple (each leaves any couple they were in). */
	pair: async ({ request, locals, params }) => {
		const x = await organiser(locals, params.id);
		if (x.drawn_at) return fail(400, { error: 'Names are already drawn. Reopen it first.' });
		const form = await request.formData();
		const a = String(form.get('a') ?? '');
		const b = String(form.get('b') ?? '');
		if (!a || !b || a === b) return fail(400, { error: 'Pick two different people.' });
		const { results } = await locals.db.prepare('SELECT user_id FROM exchange_members WHERE exchange_id = ? AND user_id IN (?, ?)').bind(x.id, a, b).all();
		if (results.length !== 2) return fail(404, { error: 'They’re not both in this Secret Santa.' });
		await locals.db.batch([
			locals.db.prepare('UPDATE exchange_members SET partner_id = NULL WHERE exchange_id = ? AND (partner_id IN (?, ?) OR user_id IN (?, ?))').bind(x.id, a, b, a, b),
			locals.db.prepare('UPDATE exchange_members SET partner_id = ? WHERE exchange_id = ? AND user_id = ?').bind(b, x.id, a),
			locals.db.prepare('UPDATE exchange_members SET partner_id = ? WHERE exchange_id = ? AND user_id = ?').bind(a, x.id, b)
		]);
		return { paired: true };
	},
	unpair: async ({ request, locals, params }) => {
		const x = await organiser(locals, params.id);
		if (x.drawn_at) return fail(400, { error: 'Names are already drawn. Reopen it first.' });
		const who = String((await request.formData()).get('user') ?? '');
		await locals.db.prepare('UPDATE exchange_members SET partner_id = NULL WHERE exchange_id = ? AND (user_id = ? OR partner_id = ?)').bind(x.id, who, who).run();
		return { unpaired: true };
	},
	/** You've opened your slip (so the organiser knows you've seen who you've got). */
	seen: async ({ locals, params }) => {
		const x = await exchangeFor(locals.db, params.id, locals.user.id);
		if (!x?.drawn_at) return { seen: false };
		await locals.db.prepare('UPDATE exchange_members SET seen_at = COALESCE(seen_at, unixepoch()) WHERE exchange_id = ? AND user_id = ?').bind(x.id, locals.user.id).run();
		return { seen: true };
	},
	reopen: async ({ locals, params }) => {
		const x = await organiser(locals, params.id);
		await locals.db.batch([
			locals.db.prepare('UPDATE exchange_members SET recipient_id = NULL WHERE exchange_id = ?').bind(x.id),
			locals.db.prepare('UPDATE exchanges SET drawn_at = NULL WHERE id = ?').bind(x.id)
		]);
		return { reopened: true };
	}
};

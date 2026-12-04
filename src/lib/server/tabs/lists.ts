import { fail, redirect } from '@sveltejs/kit';
import { ensureMaster, masterId, newId, newToken } from '#lib/server/db.ts';
import { daysUntil, storedDate } from '#lib/format.ts';
import { wholeShelf } from '#lib/server/lists.ts';
import { comingUp, myKids, myProfile } from '#lib/server/shared.ts';
import { isPaper } from '#lib/papers.ts';
import type { RequestEvent } from '@sveltejs/kit';

export const loadLists = async ({ locals }: RequestEvent) => {
	const { db, user } = locals;
	const [shelf, kids, upcoming, profile, { results: santas }] = await Promise.all([
		wholeShelf(db, user.id),
		myKids(locals),
		comingUp(locals),
		myProfile(locals),
		// Secret Santas you're in that haven't been and gone: where you're up to (never who you
		// have), and in couples, you two and your ideas together.
		db
			.prepare(
				`SELECT e.id, e.name, e.exchange_date, e.drawn_at IS NOT NULL AS drawn, e.couples, me.seen_at IS NOT NULL AS seen,
				        (SELECT COUNT(*) FROM exchange_members x WHERE x.exchange_id = e.id) AS members,
				        CASE WHEN e.couples = 1 AND (SELECT x.partner_id FROM exchange_members x WHERE x.exchange_id = e.id AND x.user_id = me.partner_id) = me.user_id
				             THEN me.partner_id END AS partner_id,
				        p.name AS partner_name,
				        (SELECT COUNT(*) FROM couple_ideas c WHERE c.exchange_id = e.id AND c.a = min(me.user_id, me.partner_id) AND c.b = max(me.user_id, me.partner_id)) AS ideas
				 FROM exchange_members me JOIN exchanges e ON e.id = me.exchange_id LEFT JOIN users p ON p.id = me.partner_id
				 WHERE me.user_id = ? AND (e.exchange_date IS NULL OR e.exchange_date >= date('now', '-1 day'))
				 ORDER BY COALESCE(e.exchange_date, '9999-12-31'), e.created_at`
			)
			.bind(user.id)
			.all<{ id: string; name: string; exchange_date: string | null; drawn: number; couples: number; seen: number; members: number; partner_id: string | null; partner_name: string | null; ideas: number }>()
	]);
	const [everything, kidSections] = await Promise.all([
		shelf.master(),
		Promise.all(kids.map(async (kid) => ({ kid: { id: kid.id, name: kid.name, birthday: kid.birthday }, everything: await shelf.master(kid.id), lists: shelf.lists(kid.id) })))
	]);
	const lists = shelf.lists();
	const friends = upcoming.filter((u) => u.days <= 45);

	const allLists = [...lists, ...kidSections.flatMap((k) => k.lists)];
	const next = allLists.filter((l) => (daysUntil(l.next_date) ?? -1) >= 0).sort((a, b) => a.next_date!.localeCompare(b.next_date!))[0] ?? null;

	// Gentle nudges: an occasion within a month with only a few gifts on it.
	const reminders = allLists
		.filter((l) => {
			const d = daysUntil(l.next_date);
			return d != null && d >= 0 && d <= 30 && l.item_count < 3;
		})
		.slice(0, 2)
		.map((l) => ({ id: l.id, name: l.name, days: daysUntil(l.next_date)!, count: l.item_count, kid: kidSections.find((k) => k.lists.some((x) => x.id === l.id))?.kid.name ?? null }));

	return {
		everything,
		lists,
		kids: kidSections,
		nextId: next?.id ?? null,
		next,
		reminders,
		friends,
		myBirthday: profile.birthday,
		santas: santas.map((x) => ({ id: x.id, name: x.name, date: x.exchange_date, drawn: !!x.drawn, seen: !!x.seen, members: x.members, couples: !!x.couples, paired: !!x.partner_id })),
		// Your couples lists, on the shelf with your own.
		coupleLists: santas.filter((x) => x.partner_id).map((x) => ({ santaId: x.id, santa: x.name, partner: x.partner_name ?? 'your partner', ideas: x.ideas }))
	};
};

export const listsActions = {
	/** The shelf, arranged by hand: each list's place, in the order given. */
	arrangeLists: async ({ request, locals }: RequestEvent) => {
		const ids = (await request.formData()).getAll('ids').map(String).slice(0, 200);
		if (!ids.length) return { arranged: 0 };
		await locals.db.batch(ids.map((id, i) => locals.db.prepare('UPDATE lists SET position = ? WHERE id = ? AND owner_id = ?').bind(i, id, locals.user.id)));
		return { arranged: ids.length };
	},
	create: async ({ request, locals }: RequestEvent) => {
		const form = await request.formData();
		const name = String(form.get('name') ?? '').trim();
		const occasion = String(form.get('occasion') ?? 'general');
		const wrap = String(form.get('wrap') ?? '');
		const kidId = String(form.get('kid_id') ?? '') || null;
		if (!name) return fail(400, { error: 'Give your list a name.' });
		if (kidId) {
			const kid = await locals.db.prepare('SELECT id FROM kids WHERE id = ? AND parent_id = ?').bind(kidId, locals.user.id).first();
			if (!kid) return fail(404, { error: 'That kid isn’t on your account.' });
		}
		const id = newId('lst');
		await locals.db
			.prepare('INSERT INTO lists (id, owner_id, kid_id, name, occasion, occasion_date, wrap) VALUES (?, ?, ?, ?, ?, ?, ?)')
			.bind(id, locals.user.id, kidId, name.slice(0, 80), occasion, storedDate(occasion, String(form.get('occasion_date') ?? '').trim()), isPaper(wrap) ? wrap : null)
			.run();
		redirect(303, `/lists/${id}`);
	},

	addKid: async ({ request, locals }: RequestEvent) => {
		const form = await request.formData();
		const name = String(form.get('name') ?? '').trim().slice(0, 40);
		const birthday = String(form.get('birthday') ?? '').trim();
		if (!name) return fail(400, { kidError: 'What’s their name?' });
		const id = newId('kid');
		await locals.db
			.prepare('INSERT INTO kids (id, parent_id, name, birthday) VALUES (?, ?, ?, ?)')
			.bind(id, locals.user.id, name, /^\d{4}-\d{2}-\d{2}$/.test(birthday) ? birthday : null)
			.run();
		await ensureMaster(locals.db, locals.user.id, id);
		// A birthday list that rolls on every year, ready to fill.
		if (/^\d{4}-\d{2}-\d{2}$/.test(birthday))
			await locals.db
				.prepare("INSERT INTO lists (id, owner_id, kid_id, name, occasion, occasion_date) VALUES (?, ?, ?, ?, 'birthday', ?)")
				.bind(newId('lst'), locals.user.id, id, `${name}’s birthday`, birthday)
				.run();
		redirect(303, `/lists/${masterId(id)}`);
	},

	/** Share someone's Everything list (yours, or a kid's). */
	shareAll: async ({ request, locals }: RequestEvent) => {
		const id = await ownMaster(locals, request);
		if (!id) return fail(404, {});
		await locals.db.prepare('UPDATE lists SET share_token = COALESCE(share_token, ?) WHERE id = ?').bind(newToken(), id).run();
		return { sharedAll: true };
	},
	unshareAll: async ({ request, locals }: RequestEvent) => {
		const id = await ownMaster(locals, request);
		if (!id) return fail(404, {});
		await locals.db.prepare('UPDATE lists SET share_token = NULL WHERE id = ?').bind(id).run();
		return { unsharedAll: true };
	}
};

async function ownMaster(locals: App.Locals, request: Request): Promise<string | null> {
	const id = String((await request.formData()).get('list') ?? '') || masterId(locals.user.id);
	const row = await locals.db.prepare("SELECT id FROM lists WHERE id = ? AND owner_id = ? AND kind = 'master'").bind(id, locals.user.id).first<{ id: string }>();
	return row?.id ?? null;
}


export type ListsData = Awaited<ReturnType<typeof loadLists>>;

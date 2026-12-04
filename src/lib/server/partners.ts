import { circleMates } from './people';
import { later, notify } from './push';

/**
 * Partners: you and your spouse (or partner), as two accounts that belong together. One asks
 * (from people in their circles), the other says yes, so nobody can be linked without agreeing.
 * Linked partners are paired automatically in couples Secret Santas.
 */
type Person = { id: string; name: string; avatar_url: string | null; sticker: string | null };
const sorted = (x: string, y: string) => (x < y ? [x, y] : [y, x]) as [string, string];

export async function partnerState(db: D1Database, me: string) {
	const { results } = await db
		.prepare(
			`SELECT p.a, p.b, p.asked_by, p.accepted_at, u.id, u.name, u.avatar_url, u.sticker FROM partners p
			 JOIN users u ON u.id = CASE WHEN p.a = ?1 THEN p.b ELSE p.a END
			 WHERE p.a = ?1 OR p.b = ?1 ORDER BY p.created_at`
		)
		.bind(me)
		.all<{ a: string; b: string; asked_by: string; accepted_at: number | null } & Person>();
	const person = (r: Person) => ({ id: r.id, name: r.name, avatar_url: r.avatar_url, sticker: r.sticker });
	const linked = results.find((r) => r.accepted_at);
	return {
		partner: linked ? person(linked) : null,
		asked: linked ? null : (results.filter((r) => !r.accepted_at && r.asked_by === me).map(person)[0] ?? null),
		askingMe: linked ? [] : results.filter((r) => !r.accepted_at && r.asked_by !== me).map(person)
	};
}

async function hasPartner(db: D1Database, id: string) {
	return !!(await db.prepare('SELECT 1 FROM partners WHERE (a = ? OR b = ?) AND accepted_at IS NOT NULL').bind(id, id).first());
}

/** Ask someone in your circles to be your partner (if they already asked you, that's a yes). */
export async function askPartner(db: D1Database, me: { id: string; name: string }, them: string): Promise<string | null> {
	if (them === me.id) return 'That’s you!';
	if (!(await circleMates(db, me.id)).some((m) => m.id === them)) return 'They need to be in one of your circles first.';
	if ((await hasPartner(db, me.id)) || (await hasPartner(db, them))) return 'One of you is already linked to a partner.';
	const [a, b] = sorted(me.id, them);
	const row = await db.prepare('SELECT asked_by FROM partners WHERE a = ? AND b = ?').bind(a, b).first<{ asked_by: string }>();
	if (row && row.asked_by === them) return acceptPartner(db, me.id, them);
	// One open request at a time: asking someone new replaces the last.
	await db.batch([
		db.prepare('DELETE FROM partners WHERE asked_by = ? AND accepted_at IS NULL').bind(me.id),
		db.prepare('INSERT INTO partners (a, b, asked_by) VALUES (?, ?, ?)').bind(a, b, me.id)
	]);
	later(
		notify(
			db,
			them,
			{ title: `${me.name.split(' ')[0]} added you as their partner`, body: 'Say yes on your Family page, and couples Secret Santas pair you up by themselves.', url: '/me/family', tag: `partner-${me.id}` },
			{ kind: 'partner', ref: `${a}|${b}` }
		)
	);
	return null;
}

/** Say yes to someone who asked: you're linked, and paired in any couples Secret Santa you're both in. */
export async function acceptPartner(db: D1Database, me: string, them: string): Promise<string | null> {
	const [a, b] = sorted(me, them);
	const row = await db.prepare('SELECT asked_by FROM partners WHERE a = ? AND b = ? AND accepted_at IS NULL').bind(a, b).first<{ asked_by: string }>();
	if (!row || row.asked_by !== them) return 'That request isn’t there any more.';
	if ((await hasPartner(db, me)) || (await hasPartner(db, them))) return 'One of you is already linked to a partner.';
	await db.batch([
		db.prepare('UPDATE partners SET accepted_at = unixepoch() WHERE a = ? AND b = ?').bind(a, b),
		// Any other open requests to or from either of you are done with.
		db.prepare('DELETE FROM partners WHERE accepted_at IS NULL AND (a IN (?, ?) OR b IN (?, ?))').bind(a, b, a, b)
	]);
	const { results } = await db
		.prepare(
			`SELECT e.id FROM exchanges e JOIN exchange_members x ON x.exchange_id = e.id AND x.user_id = ?
			 JOIN exchange_members y ON y.exchange_id = e.id AND y.user_id = ? WHERE e.couples = 1 AND e.drawn_at IS NULL`
		)
		.bind(a, b)
		.all<{ id: string }>();
	for (const x of results) await autoPair(db, x.id);
	return null;
}

/** Turn down a request, take back your own, or unlink (either of you can). */
export async function dropPartner(db: D1Database, me: string, them: string) {
	const [a, b] = sorted(me, them);
	await db.prepare('DELETE FROM partners WHERE a = ? AND b = ?').bind(a, b).run();
}

/**
 * In a couples Secret Santa that hasn't been drawn: pair up linked partners who are both in and
 * not already paired. The organiser can still change pairs by hand.
 */
export async function autoPair(db: D1Database, exchangeId: string) {
	const { results: members } = await db
		.prepare(
			`SELECT m.user_id, m.partner_id FROM exchange_members m JOIN exchanges e ON e.id = m.exchange_id
			 WHERE m.exchange_id = ? AND e.couples = 1 AND e.drawn_at IS NULL`
		)
		.bind(exchangeId)
		.all<{ user_id: string; partner_id: string | null }>();
	if (members.length < 2) return 0;
	const partnerOf = new Map(members.map((m) => [m.user_id, m.partner_id]));
	const paired = (id: string) => {
		const p = partnerOf.get(id);
		return !!p && partnerOf.get(p) === id;
	};
	const ids = members.map((m) => m.user_id);
	const { results: links } = await db
		.prepare(`SELECT a, b FROM partners WHERE accepted_at IS NOT NULL AND a IN (${ids.map(() => '?').join(',')}) AND b IN (${ids.map(() => '?').join(',')})`)
		.bind(...ids, ...ids)
		.all<{ a: string; b: string }>();
	const pairs = links.filter((l) => !paired(l.a) && !paired(l.b));
	if (!pairs.length) return 0;
	await db.batch(
		pairs.flatMap((l) => [
			db.prepare('UPDATE exchange_members SET partner_id = ? WHERE exchange_id = ? AND user_id = ?').bind(l.b, exchangeId, l.a),
			db.prepare('UPDATE exchange_members SET partner_id = ? WHERE exchange_id = ? AND user_id = ?').bind(l.a, exchangeId, l.b)
		])
	);
	return pairs.length;
}


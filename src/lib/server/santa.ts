/**
 * Secret Santa: draw names so everyone gives to exactly one other person, nobody gets
 * themselves, and nobody draws someone they're kept apart from (either way round: couples,
 * last year's pairs). Shuffling everyone into one loop and giving to the next person round is
 * tried first (it reads nicely); with pairs kept apart, any fair arrangement will do. Returns
 * null when the pairs kept apart make a draw impossible.
 */
export function drawNames<T>(people: T[], random: () => number = Math.random, apart: [T, T][] = []): Map<T, T> | null {
	const blocked = (a: T, b: T) => apart.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
	const shuffle = (arr: T[]) => {
		const out = [...arr];
		for (let i = out.length - 1; i > 0; i--) {
			const j = Math.floor(random() * (i + 1));
			[out[i], out[j]] = [out[j], out[i]];
		}
		return out;
	};
	// One loop round everyone.
	for (let tries = 0; tries < (apart.length ? 400 : 1); tries++) {
		const order = shuffle(people);
		const pairs = new Map(order.map((p, i) => [p, order[(i + 1) % order.length]]));
		if (![...pairs].some(([g, r]) => g === r || blocked(g, r))) return pairs;
	}
	// Any arrangement where nobody has themselves or someone they're kept apart from.
	for (let tries = 0; tries < 4000; tries++) {
		const receivers = shuffle(people);
		if (people.every((g, i) => g !== receivers[i] && !blocked(g, receivers[i]))) return new Map(people.map((g, i) => [g, receivers[i]]));
	}
	return null;
}

/**
 * Who draws as one: in couples mode each couple (two members who've been paired) is one unit,
 * and anyone not paired is a unit on their own. Otherwise everyone is.
 */
export function unitsOf(members: { user_id: string; partner_id: string | null }[], couples: boolean): string[][] {
	if (!couples) return members.map((m) => [m.user_id]);
	const ids = new Set(members.map((m) => m.user_id));
	const partnerOf = new Map(members.map((m) => [m.user_id, m.partner_id]));
	const done = new Set<string>();
	const units: string[][] = [];
	for (const m of members) {
		if (done.has(m.user_id)) continue;
		const p = m.partner_id;
		// A couple only when it's mutual and both are still in.
		const pair = p && ids.has(p) && partnerOf.get(p) === m.user_id && !done.has(p) ? [m.user_id, p] : [m.user_id];
		for (const id of pair) done.add(id);
		units.push(pair);
	}
	return units;
}

/**
 * Draw by units (couples, or people on their own): each unit gives to one other unit. Returns
 * each person's recipient as the first member of the unit they give to (their partner, if any,
 * comes with them), or null if it can't be done. People kept apart keep their units apart.
 */
export function drawUnits(units: string[][], random: () => number = Math.random, apart: [string, string][] = []): Map<string, string> | null {
	const lead = new Map<string, string>();
	for (const u of units) for (const id of u) lead.set(id, u[0]);
	const leads = units.map((u) => u[0]);
	const apartLeads = apart
		.map(([a, b]) => [lead.get(a), lead.get(b)] as const)
		.filter((p): p is readonly [string, string] => !!p[0] && !!p[1] && p[0] !== p[1])
		.map(([a, b]) => [a, b] as [string, string]);
	const pairs = drawNames(leads, random, apartLeads);
	if (!pairs) return null;
	const out = new Map<string, string>();
	for (const u of units) for (const id of u) out.set(id, pairs.get(u[0])!);
	return out;
}

export async function exchangeFor(db: D1Database, id: string, userId: string) {
	return db
		.prepare(
			`SELECT e.*, me.recipient_id, me.partner_id FROM exchanges e JOIN exchange_members me ON me.exchange_id = e.id
			 WHERE e.id = ? AND me.user_id = ?`
		)
		.bind(id, userId)
		.first<{
			id: string; name: string; owner_id: string; budget_cents: number | null; currency: string; exchange_date: string | null;
			invite_token: string; drawn_at: number | null; recipient_id: string | null; couples: number; partner_id: string | null;
		}>();
}

/**
 * In a couples Secret Santa: your couple (you and your partner, paired both ways round) and the
 * couple you drew, each as its two ids sorted: the key their ideas together are kept under.
 * Nulls when it isn't couples, you aren't paired, or names aren't drawn yet.
 */
export async function couplesFor(db: D1Database, exchangeId: string, userId: string) {
	const { results } = await db
		.prepare(
			`SELECT m.user_id, m.partner_id, m.recipient_id FROM exchange_members m
			 JOIN exchanges e ON e.id = m.exchange_id AND e.couples = 1 WHERE m.exchange_id = ?`
		)
		.bind(exchangeId)
		.all<{ user_id: string; partner_id: string | null; recipient_id: string | null }>();
	const partnerOf = new Map(results.map((r) => [r.user_id, r.partner_id]));
	const pairOf = (id: string | null | undefined): [string, string] | null => {
		const p = id ? partnerOf.get(id) : null;
		return id && p && partnerOf.get(p) === id ? ([id, p].sort() as [string, string]) : null;
	};
	const me = results.find((r) => r.user_id === userId);
	return { ours: me ? pairOf(userId) : null, theirs: me ? pairOf(me.recipient_id) : null };
}

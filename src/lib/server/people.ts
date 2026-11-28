import { daysUntil, nextAnnual, occasionDate } from '#lib/format.ts';

/**
 * Family and friends.
 *
 * Circles are groups of people who can see each other's lists (like a family group). Secret
 * Santa adds one more way to see a list: your match's.
 */

export interface Mate {
	id: string;
	name: string;
	avatar_url: string | null;
	birthday: string | null;
	sticker: string | null;
}

const MATES = `SELECT DISTINCT u.id, u.name, u.avatar_url, u.birthday, u.sticker FROM circle_members me
	 JOIN circle_members them ON them.circle_id = me.circle_id AND them.user_id != me.user_id
	 JOIN users u ON u.id = them.user_id
	 WHERE me.user_id = ? ORDER BY u.name`;

/** Everyone who shares at least one circle with this person. */
export async function circleMates(db: D1Database, userId: string): Promise<Mate[]> {
	const { results } = await db.prepare(MATES).bind(userId).all<Mate>();
	return results;
}

/**
 * May `viewer` see `target`'s lists? Yes for themselves, circle mates, and their Secret Santa
 * match (in a couples Secret Santa, both of the couple they have).
 */
export async function canView(db: D1Database, viewerId: string, targetId: string): Promise<boolean> {
	if (viewerId === targetId) return true;
	const row = await db
		.prepare(
			`SELECT 1 FROM circle_members a JOIN circle_members b ON b.circle_id = a.circle_id
			 WHERE a.user_id = ?1 AND b.user_id = ?2
			 UNION SELECT 1 FROM exchange_members WHERE user_id = ?1 AND recipient_id = ?2
			 UNION SELECT 1 FROM exchange_members me
			   JOIN exchanges e ON e.id = me.exchange_id AND e.couples = 1
			   JOIN exchange_members r ON r.exchange_id = me.exchange_id AND r.user_id = me.recipient_id AND r.partner_id = ?2
			   JOIN exchange_members p ON p.exchange_id = me.exchange_id AND p.user_id = ?2 AND p.partner_id = r.user_id
			 WHERE me.user_id = ?1
			 LIMIT 1`
		)
		.bind(viewerId, targetId)
		.first();
	return !!row;
}

export interface Upcoming {
	personId: string;
	name: string;
	avatar_url: string | null;
	sticker: string | null;
	/** "Birthday", or the list's name. */
	label: string;
	/** Set when it's a kid's occasion. */
	kid: string | null;
	date: string;
	days: number;
	listId: string | null;
}

/** Occasions coming up for people in your circles: birthdays and their dated lists. */
export async function upcomingInCircles(db: D1Database, userId: string, withinDays: number): Promise<Upcoming[]> {
	// Who, and their lists, in one trip to the database.
	const [{ results: mates }, { results: lists }] = (await db.batch([
		db.prepare(MATES).bind(userId),
		db
			.prepare(
				`SELECT l.id, l.owner_id, l.name, l.occasion, l.occasion_date, k.name AS kid_name FROM lists l
				 LEFT JOIN kids k ON k.id = l.kid_id
				 WHERE l.kind = 'list' AND l.owner_id IN (
				   SELECT them.user_id FROM circle_members me JOIN circle_members them ON them.circle_id = me.circle_id AND them.user_id != me.user_id
				   WHERE me.user_id = ?)`
			)
			.bind(userId)
	])) as [D1Result<Mate>, D1Result<{ id: string; owner_id: string; name: string; occasion: string; occasion_date: string | null; kid_name: string | null }>];
	if (!mates.length) return [];

	const out: Upcoming[] = [];
	const byId = new Map(mates.map((m) => [m.id, m]));
	for (const l of lists) {
		const date = occasionDate(l.occasion, l.occasion_date);
		const days = daysUntil(date);
		if (date && days != null && days >= 0 && days <= withinDays) {
			const m = byId.get(l.owner_id)!;
			out.push({ personId: m.id, name: m.name, avatar_url: m.avatar_url, sticker: m.sticker, label: l.name, kid: l.kid_name, date, days, listId: l.id });
		}
	}
	// Birthdays saved on profiles, unless a birthday list already covers them.
	for (const m of mates) {
		if (!m.birthday || out.some((u) => u.personId === m.id && !u.kid && /birthday/i.test(u.label))) continue;
		const [, mo, d] = m.birthday.split('-').map(Number);
		const date = nextAnnual(mo, d);
		const days = daysUntil(date)!;
		if (days <= withinDays) out.push({ personId: m.id, name: m.name, avatar_url: m.avatar_url, sticker: m.sticker, label: 'Birthday', kid: null, date, days, listId: null });
	}
	return out.sort((a, b) => a.days - b.days);
}

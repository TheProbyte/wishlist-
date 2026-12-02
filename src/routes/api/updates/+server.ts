import { json } from '@sveltejs/kit';
import { LATEST_UPDATE } from '#lib/updates.ts';
import type { RequestHandler } from './$types';

/** The update notes were read (or closed): don't show them again, on any device. */
export const POST: RequestHandler = async ({ locals }) => {
	await locals.db.prepare('UPDATE users SET seen_update = MAX(COALESCE(seen_update, 0), ?) WHERE id = ?').bind(LATEST_UPDATE, locals.user.id).run();
	return json({ seen: LATEST_UPDATE });
};

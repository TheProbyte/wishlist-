import { unseenNotes } from '#lib/updates.ts';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = ({ locals }) => ({
	me: locals.viewer ? { id: locals.viewer.id, name: locals.viewer.name, avatar_url: locals.viewer.avatar_url } : null,
	authEnabled: locals.authEnabled,
	// What's new since they last looked (signed in with an account only).
	news: locals.authEnabled && locals.viewer && locals.seenUpdate !== undefined ? unseenNotes(locals.seenUpdate) : []
});

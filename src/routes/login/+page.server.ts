import { redirect } from '@sveltejs/kit';
import { STATE_COOKIE } from '#lib/server/auth.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = ({ locals, url, cookies }) => {
	const next = url.searchParams.get('next') ?? '/';
	if (!locals.authEnabled || locals.viewer) redirect(303, next);
	return {
		next,
		cancelled: url.searchParams.has('cancelled'),
		expired: url.searchParams.has('expired'),
		// Signed in with Google in another browser: go back to the app.
		elsewhere: url.searchParams.has('elsewhere'),
		// This browser started signing in and is waiting for it to come back (maybe from elsewhere).
		waiting: !!cookies.get(STATE_COOKIE)
	};
};

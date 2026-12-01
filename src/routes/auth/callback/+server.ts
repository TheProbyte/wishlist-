import { redirect } from '@sveltejs/kit';
import { NEXT_COOKIE, STATE_COOKIE, finishSignIn, googleProfile, signInStarted, stateKey, upsertGoogleUser } from '#lib/server/auth.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ url, cookies, locals }) => {
	const mine = cookies.get(STATE_COOKIE);
	const next = cookies.get(NEXT_COOKIE) ?? '/';
	const state = url.searchParams.get('state');
	const code = url.searchParams.get('code');
	const secure = url.protocol === 'https:';
	if (url.searchParams.get('error')) redirect(303, '/login?cancelled=1');
	if (!code || !state) redirect(303, '/login?expired=1');

	// The usual way: Google brought you back to the browser you started in.
	if (mine && mine === state) {
		const user = await upsertGoogleUser(locals.db, await googleProfile(url.origin, code));
		await locals.db.prepare('DELETE FROM auth_handoffs WHERE state = ?').bind(await stateKey(state)).run();
		await finishSignIn(locals.db, cookies, user.id, secure);
		redirect(303, next);
	}

	// Google brought you back to a different browser (an installed app can open Google in the
	// phone's browser). Finish with Google here and leave the sign-in waiting for the app that
	// started it; this browser isn't signed in, so nobody can sign you in as them with a link.
	const started = await signInStarted(locals.db, state);
	if (!started || started.user_id) redirect(303, '/login?expired=1');
	const user = await upsertGoogleUser(locals.db, await googleProfile(url.origin, code));
	await locals.db.prepare('UPDATE auth_handoffs SET user_id = ? WHERE state = ? AND user_id IS NULL').bind(user.id, await stateKey(state)).run();
	redirect(303, '/login?elsewhere=1');
};

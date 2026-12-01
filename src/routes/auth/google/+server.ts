import { env } from 'cloudflare:workers';
import { error, redirect } from '@sveltejs/kit';
import { authEnabled, googleAuthUrl, startSignIn } from '#lib/server/auth.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ url, cookies, locals }) => {
	if (!authEnabled()) {
		const missing = [!env.GOOGLE_CLIENT_ID && 'GOOGLE_CLIENT_ID', !env.GOOGLE_CLIENT_SECRET && 'GOOGLE_CLIENT_SECRET'].filter(Boolean).join(' and ');
		error(404, `Sign-in isn’t switched on yet: ${missing} is missing.`);
	}
	const asked = url.searchParams.get('next') ?? '/';
	const next = asked.startsWith('/') && !asked.startsWith('//') ? asked : '/';
	const state = await startSignIn(locals.db, cookies, next, url.protocol === 'https:');
	redirect(302, googleAuthUrl(url.origin, state), { external: ['https://accounts.google.com'] });
};

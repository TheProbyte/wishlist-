import { env } from 'cloudflare:workers';
import { ensureMaster, newId, newToken } from './db';
import { GIVER_COOKIE } from './giving';
import { LATEST_UPDATE } from '#lib/updates.ts';
import type { User } from '#lib/types.ts';
import type { Cookies } from '@sveltejs/kit';

/**
 * Sign-in.
 *
 * With GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET set (as Worker secrets), people sign in with
 * Google and each has their own lists. Without them the app runs as one local user, as before,
 * so the site never breaks while the keys are being set up.
 *
 * The first Google account to sign in inherits the lists made in single-user mode.
 */
export function authEnabled(): boolean {
	return Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
}

export const SESSION_COOKIE = 'session';
export const SESSION_DAYS = 90;

const LOCAL_USER: User = { id: 'local', name: 'You', email: null, avatar_url: null };
let localReady = false;

export async function localUser(db: D1Database): Promise<User> {
	if (!localReady) {
		await db.prepare('INSERT OR IGNORE INTO users (id, name) VALUES (?, ?)').bind(LOCAL_USER.id, LOCAL_USER.name).run();
		await ensureMaster(db, LOCAL_USER.id);
		localReady = true;
	}
	return LOCAL_USER;
}

async function sha256(text: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
	return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The signed-in person, plus what every page needs to know about them (their colours, and this
 * device's owner marker), in the one lookup.
 */
export async function userFromSession(db: D1Database, token: string) {
	const row = await db
		.prepare(
			`SELECT u.id, u.name, u.email, u.avatar_url, u.theme, u.highlight, u.owner_mark, u.seen_update FROM sessions s JOIN users u ON u.id = s.user_id
			 WHERE s.id = ? AND s.expires_at > unixepoch()`
		)
		.bind(await sha256(token))
		.first<User & { theme: string | null; highlight: string | null; owner_mark: string | null; seen_update: number | null }>();
	if (!row) return null;
	const { theme, highlight, owner_mark, seen_update, ...user } = row;
	return { user: user as User, look: { theme, highlight }, ownerMark: owner_mark, seenUpdate: seen_update };
}

/* ---------------------------------------------------------------- signing in */

export const STATE_COOKIE = 'oauth_state';
export const NEXT_COOKIE = 'oauth_next';
const SIGN_IN_MINUTES = 30;
export const stateKey = (state: string) => sha256(`state:${state}`);

/**
 * Start signing in: a fresh state for Google, kept in this browser (a cookie) and, hashed, on
 * the server. The server copy is what lets an installed app finish signing in when Google sends
 * you back to a different browser (see pickUpSignIn).
 */
export async function startSignIn(db: D1Database, cookies: Cookies, next: string, secure: boolean): Promise<string> {
	const state = newToken() + newToken();
	await db.prepare('INSERT INTO auth_handoffs (state) VALUES (?)').bind(await stateKey(state)).run();
	if (Math.random() < 0.1) await db.prepare('DELETE FROM auth_handoffs WHERE created_at < unixepoch() - 86400').run();
	const opts = { path: '/', httpOnly: true, sameSite: 'lax', secure, maxAge: SIGN_IN_MINUTES * 60 } as const;
	cookies.set(STATE_COOKIE, state, opts);
	cookies.set(NEXT_COOKIE, next, opts);
	return state;
}

/** Signed in, in this browser: its session, its owner marker, and claims made before signing in. */
export async function finishSignIn(db: D1Database, cookies: Cookies, userId: string, secure: boolean): Promise<string> {
	const token = await createSession(db, userId);
	cookies.set(SESSION_COOKIE, token, { path: '/', httpOnly: true, sameSite: 'lax', secure, maxAge: SESSION_DAYS * 86400 });
	// From now on this device keeps your surprises hidden, even after you sign out.
	await rememberOwner(db, cookies, userId, secure);
	// Gifts claimed on share links before signing in become this account's claims.
	const giver = cookies.get(GIVER_COOKIE);
	if (giver) await db.prepare('UPDATE claims SET giver_user_id = ? WHERE giver_token = ? AND giver_user_id IS NULL').bind(userId, giver).run();
	for (const name of [STATE_COOKIE, NEXT_COOKIE]) {
		cookies.delete(name, { path: '/' });
		cookies.delete(name, { path: '/auth' });
	}
	return token;
}

/**
 * Google sent you back to a different browser than the one you started in (an installed app can
 * open Google in the phone's browser). That browser finished with Google and left the sign-in
 * waiting; this browser, holding the state it started with, picks it up. Only the browser that
 * started can, so nobody can sign you in as them by sending you a link.
 */
export async function pickUpSignIn(db: D1Database, cookies: Cookies, secure: boolean): Promise<string | null> {
	const state = cookies.get(STATE_COOKIE);
	if (!state) return null;
	const key = await stateKey(state);
	const row = await db
		.prepare('SELECT user_id FROM auth_handoffs WHERE state = ? AND user_id IS NOT NULL AND created_at > unixepoch() - ?')
		.bind(key, SIGN_IN_MINUTES * 60)
		.first<{ user_id: string }>();
	if (!row) return null;
	// Once only.
	const taken = await db.prepare('DELETE FROM auth_handoffs WHERE state = ? AND user_id = ?').bind(key, row.user_id).run();
	if (!taken.meta.changes) return null;
	return finishSignIn(db, cookies, row.user_id, secure);
}

/** The server's record of a sign-in started with this state, if it's still fresh. */
export async function signInStarted(db: D1Database, state: string) {
	return db
		.prepare('SELECT user_id FROM auth_handoffs WHERE state = ? AND created_at > unixepoch() - ?')
		.bind(await stateKey(state), SIGN_IN_MINUTES * 60)
		.first<{ user_id: string | null }>();
}

export async function createSession(db: D1Database, userId: string): Promise<string> {
	const token = newToken() + newToken();
	await db
		.prepare('INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, unixepoch() + ?)')
		.bind(await sha256(token), userId, SESSION_DAYS * 86400)
		.run();
	// Tidy up expired sessions now and then.
	if (Math.random() < 0.05) await db.prepare('DELETE FROM sessions WHERE expires_at < unixepoch()').run();
	return token;
}

export async function deleteSession(db: D1Database, token: string) {
	await db.prepare('DELETE FROM sessions WHERE id = ?').bind(await sha256(token)).run();
}

/* ------------------------------------------------------------------ Google */

export function googleAuthUrl(origin: string, state: string): string {
	const params = new URLSearchParams({
		client_id: env.GOOGLE_CLIENT_ID!,
		redirect_uri: `${origin}/auth/callback`,
		response_type: 'code',
		scope: 'openid email profile',
		state,
		prompt: 'select_account'
	});
	return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

export interface GoogleProfile {
	sub: string;
	email: string | null;
	name: string;
	picture: string | null;
}

/** Swap the one-time code for the signed-in person's profile. */
export async function googleProfile(origin: string, code: string): Promise<GoogleProfile> {
	const res = await fetch('https://oauth2.googleapis.com/token', {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({
			code,
			client_id: env.GOOGLE_CLIENT_ID!,
			client_secret: env.GOOGLE_CLIENT_SECRET!,
			redirect_uri: `${origin}/auth/callback`,
			grant_type: 'authorization_code'
		})
	});
	if (!res.ok) throw new Error(`Google token exchange failed (${res.status})`);
	const { id_token } = (await res.json()) as { id_token?: string };
	if (!id_token) throw new Error('Google sent no ID token');
	// The token came straight from Google over TLS in exchange for our secret, so its claims
	// can be read without re-verifying the signature (OpenID Connect Core §3.1.3.7).
	const claims = JSON.parse(atob(id_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))) as Record<string, unknown>;
	if (claims.aud !== env.GOOGLE_CLIENT_ID) throw new Error('ID token is for another app');
	if (claims.iss !== 'https://accounts.google.com' && claims.iss !== 'accounts.google.com') throw new Error('ID token has the wrong issuer');
	if (typeof claims.exp === 'number' && claims.exp * 1000 < Date.now()) throw new Error('ID token has expired');
	return {
		sub: String(claims.sub),
		email: typeof claims.email === 'string' ? claims.email : null,
		name: typeof claims.name === 'string' && claims.name ? claims.name : typeof claims.email === 'string' ? claims.email.split('@')[0] : 'Friend',
		picture: typeof claims.picture === 'string' ? claims.picture : null
	};
}

/** Find or create the account for a Google profile. */
export async function upsertGoogleUser(db: D1Database, p: GoogleProfile): Promise<User> {
	const existing = await db.prepare('SELECT id FROM users WHERE google_sub = ?').bind(p.sub).first<{ id: string }>();
	let id = existing?.id;
	if (id) {
		await db.prepare('UPDATE users SET email = ?, name = ?, avatar_url = ? WHERE id = ?').bind(p.email, p.name, p.picture, id).run();
	} else {
		// The very first account takes over the lists made before sign-in existed.
		const anyAccount = await db.prepare('SELECT 1 FROM users WHERE google_sub IS NOT NULL LIMIT 1').first();
		const local = anyAccount ? null : await db.prepare("SELECT id FROM users WHERE id = 'local' AND google_sub IS NULL").first<{ id: string }>();
		if (local) {
			id = local.id;
			await db.prepare('UPDATE users SET google_sub = ?, email = ?, name = ?, avatar_url = ? WHERE id = ?').bind(p.sub, p.email, p.name, p.picture, id).run();
		} else {
			id = newId('usr');
			// New here: every update so far counts as seen (no notes about things before your time).
			await db.prepare('INSERT INTO users (id, google_sub, email, name, avatar_url, seen_update) VALUES (?, ?, ?, ?, ?, ?)').bind(id, p.sub, p.email, p.name, p.picture, LATEST_UPDATE).run();
		}
	}
	await ensureMaster(db, id);
	return { id, name: p.name, email: p.email, avatar_url: p.picture };
}

/* ------------------------------------------------ keeping surprises from the owner */

/**
 * Every device you've signed in on keeps a private marker for you (a long-lived cookie that
 * signing out doesn't clear). Your own share links check it, so on those devices claims stay
 * hidden even when you're signed out. Up to four people's markers are kept, for shared devices.
 */
export const OWNER_COOKIE = 'giver_me';
const OWNER_COOKIE_YEARS = 5;
const MAX_MARKS = 4;

export function ownerMarks(cookies: Cookies): string[] {
	return (cookies.get(OWNER_COOKIE) ?? '').split('.').filter((m) => /^[A-Za-z0-9_-]{20,64}$/.test(m));
}

/** Make sure this device carries the signed-in person's marker. */
export async function rememberOwner(db: D1Database, cookies: Cookies, userId: string, secure: boolean, known?: string | null) {
	let mark = known !== undefined ? known : ((await db.prepare('SELECT owner_mark FROM users WHERE id = ?').bind(userId).first<{ owner_mark: string | null }>())?.owner_mark ?? null);
	if (!mark) {
		mark = newToken() + newToken();
		await db.prepare('UPDATE users SET owner_mark = ? WHERE id = ? AND owner_mark IS NULL').bind(mark, userId).run();
		mark = (await db.prepare('SELECT owner_mark FROM users WHERE id = ?').bind(userId).first<{ owner_mark: string | null }>())?.owner_mark ?? mark;
	}
	const marks = ownerMarks(cookies);
	if (marks[0] === mark) return;
	const next = [mark, ...marks.filter((m) => m !== mark)].slice(0, MAX_MARKS);
	cookies.set(OWNER_COOKIE, next.join('.'), { path: '/', httpOnly: true, sameSite: 'lax', secure, maxAge: OWNER_COOKIE_YEARS * 365 * 86400 });
}

/** Whether this device belongs to the person who owns `ownerId`'s lists (signed in or not). */
export async function isOwnersDevice(db: D1Database, cookies: Cookies, ownerId: string): Promise<boolean> {
	const marks = ownerMarks(cookies);
	if (!marks.length) return false;
	const row = await db.prepare('SELECT owner_mark FROM users WHERE id = ?').bind(ownerId).first<{ owner_mark: string | null }>();
	return !!row?.owner_mark && marks.includes(row.owner_mark);
}

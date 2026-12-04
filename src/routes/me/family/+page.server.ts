import { fail } from '@sveltejs/kit';
import { loadMe, meActions } from '#lib/server/tabs/me.ts';
import { circleMates } from '#lib/server/people.ts';
import { acceptPartner, askPartner, dropPartner, partnerState } from '#lib/server/partners.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
	const { locals } = event;
	const [me, partners, mates] = await Promise.all([
		loadMe(event),
		locals.authEnabled ? partnerState(locals.db, locals.user.id) : null,
		locals.authEnabled ? circleMates(locals.db, locals.user.id) : []
	]);
	return { ...me, partners, mates: mates.map((m) => ({ id: m.id, name: m.name, avatar_url: m.avatar_url, sticker: m.sticker })) };
};

const them = async (request: Request) => String((await request.formData()).get('id') ?? '');

export const actions: Actions = {
	saveKid: (event) => meActions.saveKid(event),
	deleteKid: (event) => meActions.deleteKid(event),
	askPartner: async ({ request, locals }) => {
		const problem = await askPartner(locals.db, locals.user, await them(request));
		return problem ? fail(400, { partnerError: problem }) : { asked: true };
	},
	acceptPartner: async ({ request, locals }) => {
		const problem = await acceptPartner(locals.db, locals.user.id, await them(request));
		return problem ? fail(400, { partnerError: problem }) : { accepted: true };
	},
	dropPartner: async ({ request, locals }) => {
		await dropPartner(locals.db, locals.user.id, await them(request));
		return { dropped: true };
	}
};

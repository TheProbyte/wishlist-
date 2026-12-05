/**
 * Update notes: what's new, shown once to everyone signed in, the next time they open the app.
 * Updates they missed are combined into one pop-up (newest first). New accounts start with all of
 * these seen.
 *
 * To announce an update, add an entry at the top with the next id. Keep each note to a line, in
 * plain words.
 */
export interface Update {
	id: number;
	/** YYYY-MM-DD */
	date: string;
	notes: string[];
}

export const UPDATES: Update[] = [
	{
		id: 9,
		date: '2026-12-05',
		notes: [
			'Amazon wedding and baby registries import now: paste the link wherever you paste a link. Gifts that are already bought are left out.',
			'The Add to The Giver bookmark works on registries too, and can put gifts on your shared couple list: pick “You & …” under Who’s it for. To get the new version, add the bookmark again from You → Tools.'
		]
	},
	{
		id: 8,
		date: '2026-12-04',
		notes: ['On your couple’s shared list you can pick several at once and delete them: hold a gift (or tap the tick box button), tap the others, then Delete. In rows, swipe one left to delete it. Undo puts them back.']
	},
	{
		id: 7,
		date: '2026-12-04',
		notes: ['On someone’s list, “Most wanted” now always shows their own top three. If one’s taken it stays there, marked taken, instead of the next gift moving up.']
	},
	{
		id: 6,
		date: '2026-12-04',
		notes: ['Secret Santa cards on the Lists tab have a new Santa hat, and the Christmas lights on your shelves now end on a whole bulb.']
	},
	{
		id: 5,
		date: '2026-12-04',
		notes: ['Your couple’s shared list now looks and works like your own lists: photo cards or rows, the same gift editor, hearts, details and links. A “Shared list” tag shows it’s the two of yours.']
	},
	{
		id: 4,
		date: '2026-12-04',
		notes: ['Your Secret Santas show on the Lists tab while they’re on, with where things are up to. In a couples one, your ideas together sit on your shelf next to Everything.']
	},
	{
		id: 3,
		date: '2026-12-04',
		notes: ['Paste any Amazon list wherever you paste a link (wish lists, gift lists, baby and wedding registries) and pick which gifts to add. Pasted inside one of your lists, they go on that list too.']
	},
	{
		id: 2,
		date: '2026-12-04',
		notes: [
			'Add your partner on your Family page (You → Family). Once they say yes, couples Secret Santas pair you two up by themselves.',
			'Paste an Amazon wish list or registry (or an Elfster list) into your couple’s ideas and pick which gifts to add.'
		]
	},
	{
		id: 1,
		date: '2026-12-02',
		notes: [
			'Update notes, like these: after an update you’ll see what’s new, once.',
			'Couples Secret Santa: each couple has a shared list of ideas for the two of you, separate from your own lists.',
			'Add gifts to your couple’s list straight from your own list. Whoever gets one, it’s taken in both places, and you never see who.'
		]
	}
];

export const LATEST_UPDATE = Math.max(0, ...UPDATES.map((u) => u.id));

/** The notes someone hasn't seen yet, newest first, all in one list. */
export function unseenNotes(seen: number | null | undefined, updates: Update[] = UPDATES): string[] {
	return updates.filter((u) => u.id > (seen ?? 0))
		.sort((a, b) => b.id - a.id)
		.flatMap((u) => u.notes);
}

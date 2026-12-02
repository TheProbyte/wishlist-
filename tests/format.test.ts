import { test } from 'node:test';
import assert from 'node:assert/strict';
import { occasionDate, milestone, nextAnnual, storedDate, withKid, giftKey } from '../src/lib/format.ts';

const at = (s: string) => {
	const [y, m, d] = s.split('-').map(Number);
	return new Date(y, m - 1, d, 15, 0);
};

test('Christmas needs no date and always means the next Dec 25', () => {
	assert.equal(occasionDate('christmas', null, at('2026-11-13')), '2026-12-25');
	assert.equal(occasionDate('christmas', null, at('2026-12-25')), '2026-12-25');
	assert.equal(occasionDate('christmas', null, at('2026-12-26')), '2027-12-25');
	assert.equal(storedDate('christmas', '2026-12-25'), null);
});

test('Birthday rolls to the next one every year', () => {
	assert.equal(occasionDate('birthday', '1995-03-04', at('2026-11-13')), '2027-03-04');
	assert.equal(occasionDate('birthday', '1995-12-02', at('2026-11-13')), '2026-12-02');
	assert.equal(milestone('birthday', '1995-12-02', at('2026-11-13')), 'turns 31');
	assert.equal(milestone('birthday', '1995-03-04', at('2026-11-13')), 'turns 32');
	assert.equal(milestone('anniversary', '2020-06-01', at('2026-11-13')), '7 years');
});

test('Leap-day birthdays land on Feb 28 in other years', () => {
	assert.equal(nextAnnual(2, 29, at('2026-11-13')), '2027-02-28');
	assert.equal(nextAnnual(2, 29, at('2027-11-13')), '2028-02-29');
});

test('Anytime lists have no date; one-off dates stay as entered', () => {
	assert.equal(occasionDate('general', '2026-05-05'), null);
	assert.equal(occasionDate('wedding', '2027-06-12', at('2026-11-13')), '2027-06-12');
});

test('Secret Santa: everyone gives to one other person, nobody draws themselves', async () => {
	const { drawNames } = await import('../src/lib/server/santa.ts');
	for (let n = 2; n <= 12; n++) {
		const people = Array.from({ length: n }, (_, i) => `p${i}`);
		for (let trial = 0; trial < 50; trial++) {
			const pairs = drawNames(people)!;
			assert.equal(pairs.size, n);
			assert.equal(new Set(pairs.values()).size, n, 'each person receives exactly once');
			for (const [giver, receiver] of pairs) assert.notEqual(giver, receiver);
		}
	}
});

test('withKid names a child once', () => {
	assert.equal(withKid('Kya', 'Kya’s birthday'), 'Kya’s birthday');
	assert.equal(withKid('kya', 'Kya’s birthday'), 'Kya’s birthday');
	assert.equal(withKid('Kya', 'Christmas'), 'Kya’s Christmas');
	assert.equal(withKid(null, 'Birthday'), 'Birthday');
});

test('giftKey matches the same product however it was linked', () => {
	const a = giftKey('https://www.amazon.com/Some-Long-Name/dp/B07XJ8C8F5/ref=sr_1_3?keywords=x');
	assert.equal(a, 'amazon:B07XJ8C8F5');
	assert.equal(giftKey('https://amazon.com/gp/product/B07XJ8C8F5'), a);
	assert.equal(giftKey('https://www.amazon.com/dp/b07xj8c8f5?th=1'), a);
	assert.equal(giftKey('https://shop.example.com/products/mug/?utm_source=x'), giftKey('https://shop.example.com/products/mug'));
	assert.notEqual(giftKey('https://shop.example.com/products/mug'), giftKey('https://shop.example.com/products/plate'));
	assert.equal(giftKey('not a link'), null);
});

test('Secret Santa: people kept apart never draw each other', async () => {
	const { drawNames } = await import('../src/lib/server/santa.ts');
	const people = ['ann', 'bo', 'cy', 'di', 'ed', 'fay'];
	const apart: [string, string][] = [['ann', 'bo'], ['cy', 'di'], ['ann', 'ed']];
	for (let trial = 0; trial < 200; trial++) {
		const pairs = drawNames(people, Math.random, apart)!;
		assert.ok(pairs, 'a draw is possible');
		assert.equal(new Set(pairs.values()).size, people.length);
		for (const [g, r] of pairs) {
			assert.notEqual(g, r);
			assert.ok(!apart.some(([x, y]) => (x === g && y === r) || (x === r && y === g)), `${g} drew ${r}`);
		}
	}
	// Three people where two are kept apart from the third: nobody can give to the third.
	assert.equal(drawNames(['a', 'b', 'c'], Math.random, [['a', 'c'], ['b', 'c']]), null);
});

test('Secret Santa in couples: each couple draws another couple, never themselves', async () => {
	const { unitsOf, drawUnits } = await import('../src/lib/server/santa.ts');
	const members = [
		{ user_id: 'kade', partner_id: 'kel' }, { user_id: 'kel', partner_id: 'kade' },
		{ user_id: 'cam', partner_id: 'rosie' }, { user_id: 'rosie', partner_id: 'cam' },
		{ user_id: 'jar', partner_id: 'em' }, { user_id: 'em', partner_id: 'jar' },
		{ user_id: 'sam', partner_id: 'liv' }, { user_id: 'liv', partner_id: 'sam' }
	];
	const units = unitsOf(members, true);
	assert.equal(units.length, 4, 'four couples');
	const coupleOf = (id: string) => units.find((u) => u.includes(id))!;
	for (let trial = 0; trial < 200; trial++) {
		const out = drawUnits(units)!;
		assert.equal(out.size, 8);
		for (const u of units) {
			// Both partners have the same couple, and it isn't their own.
			assert.equal(out.get(u[0]), out.get(u[1]));
			assert.ok(!u.includes(out.get(u[0])!), `${u.join('+')} drew themselves`);
		}
		// Every couple is given to exactly once.
		assert.equal(new Set(units.map((u) => coupleOf(out.get(u[0])!)[0])).size, 4);
	}
	// Not paired both ways, or a partner who left: on their own.
	assert.deepEqual(unitsOf([{ user_id: 'a', partner_id: 'b' }, { user_id: 'b', partner_id: null }, { user_id: 'c', partner_id: 'gone' }], true), [['a'], ['b'], ['c']]);
	// Couples mode off: everyone on their own.
	assert.equal(unitsOf(members, false).length, 8);
	// Kept apart across couples: those couples never draw each other.
	for (let trial = 0; trial < 100; trial++) {
		const out = drawUnits(units, Math.random, [['kade', 'rosie']])!;
		assert.notEqual(coupleOf(out.get('kade')!)[0], 'cam');
		assert.notEqual(coupleOf(out.get('cam')!)[0], 'kade');
	}
});

test('Update notes: missed updates come together in one list, newest first', async () => {
	const { unseenNotes, LATEST_UPDATE, UPDATES } = await import('../src/lib/updates.ts');
	const updates = [
		{ id: 1, date: '2026-12-02', notes: ['one'] },
		{ id: 3, date: '2026-12-09', notes: ['three a', 'three b'] },
		{ id: 2, date: '2026-12-05', notes: ['two'] }
	];
	assert.deepEqual(unseenNotes(1, updates), ['three a', 'three b', 'two']);
	assert.deepEqual(unseenNotes(3, updates), []);
	assert.deepEqual(unseenNotes(null, updates), ['three a', 'three b', 'two', 'one']);
	// The real list: ids are unique, and the latest is the highest.
	assert.equal(new Set(UPDATES.map((u) => u.id)).size, UPDATES.length);
	assert.equal(LATEST_UPDATE, Math.max(...UPDATES.map((u) => u.id)));
});

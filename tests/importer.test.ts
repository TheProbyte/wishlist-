import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseProductPage, parsePrice, normaliseUrl, storeName } from '../src/lib/server/importer.ts';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

test('Amazon page: title, price, big image, size and colour', () => {
	const url = new URL('https://www.amazon.com/Levis-Mens-Regular-Jeans/dp/B0018OKX68/ref=sr_1_3?th=1&psc=1');
	const r = parseProductPage(url, fixture('amazon-jeans.html'));
	assert.equal(r.ok, true);
	assert.equal(r.url, 'https://www.amazon.com/dp/B0018OKX68');
	assert.equal(r.store, 'Amazon');
	assert.equal(r.title, 'Levi\'s Men\'s 505 Regular Fit Jeans');
	assert.equal(r.price_cents, 4499);
	assert.equal(r.currency, 'USD');
	assert.equal(r.image_url, 'https://m.media-amazon.com/images/I/71bigjeans._AC_SL1500_.jpg');
	assert.deepEqual(r.specifics, [
		{ label: 'Size', value: '32W x 30L' },
		{ label: 'Colour', value: 'Dark Stonewash' }
	]);
	assert.equal(r.availability, 'in_stock');
	assert.equal(r.category_id, 'cat_clothes');
	assert.match(r.description ?? '', /100% Cotton/);
});

test('Amazon: hidden "unavailable" templates do not mean sold out', () => {
	const r = parseProductPage(new URL('https://www.amazon.com/dp/B09NMBB5YL'), fixture('amazon-hidden-oos.html'));
	assert.equal(r.availability, 'in_stock');
	assert.equal(r.price_cents, 4999);
});

test('Amazon: really sold out', () => {
	const r = parseProductPage(new URL('https://www.amazon.com/dp/B000000000'), fixture('amazon-oos.html'));
	assert.equal(r.availability, 'out_of_stock');
});

test('Amazon bot wall: blocked, but still a usable title from the link', () => {
	const url = new URL('https://www.amazon.co.uk/Sony-WH-1000XM5-Wireless-Cancelling-Headphones/dp/B09XS7JWHH');
	const r = parseProductPage(url, fixture('amazon-captcha.html'));
	assert.equal(r.blocked, true);
	assert.equal(r.title, 'Sony WH 1000XM5 Wireless Cancelling Headphones');
	assert.equal(r.currency, 'GBP');
	assert.equal(r.category_id, 'cat_tech');
	assert.match(r.error ?? '', /blocked/);
});

test('Shopify-style JSON-LD product', () => {
	const r = parseProductPage(new URL('https://www.allbirds.com/products/mens-tree-runners?utm_source=x'), fixture('shopify.html'));
	assert.equal(r.ok, true);
	assert.equal(r.url, 'https://www.allbirds.com/products/mens-tree-runners');
	assert.equal(r.title, "Men's Tree Runners - Jet Black");
	assert.equal(r.price_cents, 9800);
	assert.equal(r.currency, 'USD');
	assert.equal(r.image_url, 'https://cdn.allbirds.com/image/upload/tree-runner-1.png');
	assert.equal(r.store, 'Allbirds');
	assert.equal(r.availability, 'in_stock');
	assert.equal(r.category_id, 'cat_shoes');
});

test('Shop with only meta tags: relative image, European price', () => {
	const r = parseProductPage(new URL('https://littleshop.example.com/p/pourover'), fixture('meta-only.html'));
	assert.equal(r.ok, true);
	assert.equal(r.title, 'Ceramic Pour-Over Coffee Set');
	assert.equal(r.image_url, 'https://littleshop.example.com/media/pourover.jpg');
	assert.equal(r.price_cents, 124900);
	assert.equal(r.currency, 'EUR');
});

test('Error pages are not products', () => {
	const r = parseProductPage(new URL('https://shop.example.com/items/cozy-wool-blanket'), '<title>Just a moment...</title>', { status: 403 });
	assert.equal(r.blocked, true);
	assert.equal(r.title, 'Cozy Wool Blanket');
});

test('price parsing', () => {
	assert.deepEqual(parsePrice('$1,299.99'), { cents: 129999, currency: 'USD' });
	assert.deepEqual(parsePrice('1.299,99 €'), { cents: 129999, currency: 'EUR' });
	assert.deepEqual(parsePrice('£24'), { cents: 2400, currency: 'GBP' });
	assert.deepEqual(parsePrice('CA$ 19,99'), { cents: 1999, currency: 'CAD' });
	assert.equal(parsePrice('free'), null);
});

test('URL handling', () => {
	assert.equal(normaliseUrl('look at this https://a.co/d/abc123 !!')?.toString(), 'https://a.co/d/abc123');
	assert.equal(normaliseUrl('etsy.com/listing/123/mug')?.hostname, 'etsy.com');
	assert.equal(normaliseUrl('http://localhost:8787/admin'), null);
	assert.equal(normaliseUrl('http://192.168.1.1/'), null);
	assert.equal(normaliseUrl('file:///etc/passwd'), null);
	assert.equal(storeName(new URL('https://www.johnlewis.com/x')), 'John Lewis');
	assert.equal(storeName(new URL('https://shop.example.co.uk/x')), 'Example');
});

test('Amazon wish list page: every item with title, link, picture and price', async () => {
	const { parseAmazonWishlist } = await import('../src/lib/server/importer.ts');
	const html = `<ul id="g-items">
<li data-id="X" data-itemid="I1" data-price="24.99" class="g-item-sortable"><div><img src="https://m.media-amazon.com/images/I/81abc._SS135_.jpg">
<a id="itemName_I1" class="a-link-normal" title="Hydro Flask 32 oz" href="/dp/B01ACATW7E/?coliid=I1">Hydro Flask 32 oz Wide Mouth</a></div></li>
<li data-id="X" data-itemid="I2" data-price="-Infinity" class="g-item-sortable"><div><img src="https://m.media-amazon.com/images/I/71xyz._SS135_.jpg">
<a id="itemName_I2" href="/dp/B07FZ8S74R/">Echo Dot</a><span class="a-price"><span class="a-offscreen">$49.99</span></span></div></li>
</ul>`;
	const items = parseAmazonWishlist(html, new URL('https://www.amazon.com/hz/wishlist/ls/ABC123'));
	assert.equal(items.length, 2);
	assert.equal(items[0].title, 'Hydro Flask 32 oz Wide Mouth');
	assert.equal(items[0].url, 'https://www.amazon.com/dp/B01ACATW7E/?coliid=I1');
	assert.equal(items[0].price, 24.99);
	assert.equal(items[0].image_url, 'https://m.media-amazon.com/images/I/81abc.jpg');
	assert.equal(items[1].price, '$49.99');
});

test('Details read in the browser win, with no fetch when complete', async () => {
	const { importWithHint } = await import('../src/lib/server/importer.ts');
	const r = await importWithHint({ url: 'https://www.amazon.com/Some-Thing/dp/B000000001?ref=x', title: 'Amazon.com: Wool Socks', image_url: 'https://img.example/s.jpg', price: '$12.50', specifics: [{ label: 'Size', value: 'L' }] });
	assert.equal(r.ok, true);
	assert.equal(r.url, 'https://www.amazon.com/dp/B000000001');
	assert.equal(r.title, 'Wool Socks');
	assert.equal(r.price_cents, 1250);
	assert.equal(r.currency, 'USD');
	assert.deepEqual(r.specifics, [{ label: 'Size', value: 'L' }]);
	assert.equal(r.category_id, 'cat_clothes');
});

test('Amazon wish list: works whatever order the link attributes come in', async () => {
	const { parseAmazonWishlist } = await import('../src/lib/server/importer.ts');
	const html = `<ul id="g-items">
<li data-id="L1" data-itemId="IAAA" data-price="129.0" class="a-spacing-none g-item-sortable">
  <div class="a-row"><a class="a-link-normal" href="/dp/B0BX1/?coliid=IAAA&ref_=lv_ov_lig_dp_it" title="Instant Pot Duo 7-in-1"><img alt="Instant Pot" src="https://m.media-amazon.com/images/I/71V._SS135_.jpg"></a></div>
  <h2 class="a-size-base"><a class="a-link-normal" title="Instant Pot Duo 7-in-1 Electric Pressure Cooker" href="/dp/B0BX1/?coliid=IAAA" id="itemName_IAAA">Instant Pot Duo 7-in-1 Electric Pressure Cooker</a></h2>
  <ul class="a-unordered-list"><li><span>Add to cart</span></li></ul>
</li>
<li data-id="L1" data-itemId="IBBB" data-price="-Infinity" class="a-spacing-none g-item-sortable">
  <a href="/dp/B0CC2/" class="a-link-normal" title="Kindle Paperwhite"><img src="https://m.media-amazon.com/images/I/61K._SS135_.jpg"></a>
  <span class="a-price"><span class="a-offscreen">$149.99</span></span>
</li>
</ul>`;
	const items = parseAmazonWishlist(html, new URL('https://www.amazon.com/hz/wishlist/ls/ABC'));
	assert.equal(items.length, 2);
	assert.equal(items[0].title, 'Instant Pot Duo 7-in-1 Electric Pressure Cooker');
	assert.equal(items[0].price, 129);
	assert.equal(items[0].image_url, 'https://m.media-amazon.com/images/I/71V.jpg');
	assert.equal(items[1].title, 'Kindle Paperwhite');
	assert.equal(items[1].url, 'https://www.amazon.com/dp/B0CC2/');
	assert.equal(items[1].price, '$149.99');
});

test('Amazon gift lists (registries): owner links count, tiles are read', async () => {
	const { isAmazonWishlist, parseAmazonWishlist } = await import('../src/lib/server/importer.ts');
	assert.equal(isAmazonWishlist(new URL('https://www.amazon.com/registries/gl/owner-view/3LMO0WXVVPO88')), true);
	assert.equal(isAmazonWishlist(new URL('https://www.amazon.com/registries/gl/guest-view/3LMO0WXVVPO88')), true);
	const html = `<div class="gl-items">
<div class="tile"><a href="/dp/B08N5WRWNW?ref=gl" aria-label="Echo Dot (4th Gen) smart speaker"><img src="https://m.media-amazon.com/images/I/714._AC_SR200_.jpg" alt="Echo Dot"></a>
<a href="/dp/B08N5WRWNW?ref=gl">Echo Dot (4th Gen) smart speaker</a><span class="a-price"><span class="a-offscreen">$49.99</span></span></div>
<div class="tile"><a href="/dp/B07PGL2ZSL"><img src="https://m.media-amazon.com/images/I/81q._AC_SR200_.jpg" alt="Fire TV Stick 4K streaming device"></a><span class="a-offscreen">$39.99</span></div>
<a href="/dp/B07PGL2ZSL">See more</a>
</div>`;
	const items = parseAmazonWishlist(html, new URL('https://www.amazon.com/registries/gl/guest-view/X'));
	assert.equal(items.length, 2);
	assert.deepEqual(items.map((i) => i.title), ['Echo Dot (4th Gen) smart speaker', 'Fire TV Stick 4K streaming device']);
	assert.deepEqual(items.map((i) => i.price), ['$49.99', '$39.99']);
	assert.equal(items[0].url, 'https://www.amazon.com/dp/B08N5WRWNW');
	assert.equal(items[1].image_url, 'https://m.media-amazon.com/images/I/81q.jpg');
});

/* ------------------------------------------------ links shared from a phone */

import { resolveShortLink, isAmazonWishlist } from '../src/lib/server/importer.ts';

/** A pretend network: each URL answers with a redirect (or a page). */
function fakeFetch(routes: Record<string, { status: number; location?: string }>) {
	const asked: string[] = [];
	const fetcher = (async (input: string | URL | Request) => {
		const url = String(input);
		asked.push(url);
		const r = routes[url] ?? { status: 404 };
		return new Response(null, { status: r.status, headers: r.location ? { location: r.location } : {} });
	}) as typeof fetch;
	return { fetcher, asked };
}

test('Amazon app share text: the link is pulled out of the words around it', () => {
	const u = normaliseUrl('Check out this deal on Amazon! Sony Headphones https://a.co/d/7xKpQ2m');
	assert.equal(u?.toString(), 'https://a.co/d/7xKpQ2m');
});

test('a.co short link: stops at the product even if Amazon then shows our server its robot check', async () => {
	const { fetcher } = fakeFetch({
		'https://a.co/d/7xKpQ2m': { status: 301, location: 'https://www.amazon.com/dp/B09XS7JWHH?ref_=cm_sw_r_apan' },
		'https://www.amazon.com/dp/B09XS7JWHH?ref_=cm_sw_r_apan': { status: 302, location: 'https://www.amazon.com/errors/validateCaptcha' }
	});
	assert.equal(await resolveShortLink('Look https://a.co/d/7xKpQ2m', fetcher), 'https://www.amazon.com/dp/B09XS7JWHH?ref_=cm_sw_r_apan');
});

test('amzn.to via a tracking hop to a mobile product page', async () => {
	const { fetcher, asked } = fakeFetch({
		'https://amzn.to/3AbCdEf': { status: 301, location: 'https://www.amazon.com/gp/r.html?C=XYZ&U=%2Fgp%2Faw%2Fd%2FB0018OKX68' },
		'https://www.amazon.com/gp/r.html?C=XYZ&U=%2Fgp%2Faw%2Fd%2FB0018OKX68': { status: 302, location: '/gp/aw/d/B0018OKX68?psc=1' }
	});
	assert.equal(await resolveShortLink('https://amzn.to/3AbCdEf', fetcher), 'https://www.amazon.com/gp/aw/d/B0018OKX68?psc=1');
	assert.equal(asked.length, 2);
});

test('a.co link to a wish list resolves to the wish list', async () => {
	const { fetcher } = fakeFetch({
		'https://a.co/d/wl123': { status: 301, location: 'https://www.amazon.com/hz/wishlist/ls/2ABCDEFGHIJ?ref_=wl_share' }
	});
	const out = await resolveShortLink('https://a.co/d/wl123', fetcher);
	assert.equal(out, 'https://www.amazon.com/hz/wishlist/ls/2ABCDEFGHIJ?ref_=wl_share');
	assert.equal(isAmazonWishlist(new URL(out)), true);
});

test('short link that fails to load: the original link is kept, nothing breaks', async () => {
	const fetcher = (async () => {
		throw new Error('offline');
	}) as typeof fetch;
	assert.equal(await resolveShortLink('https://a.co/d/zzz', fetcher), 'https://a.co/d/zzz');
});

test('mobile Amazon product links parse to the same clean product', () => {
	for (const link of [
		'https://www.amazon.com/gp/aw/d/B0018OKX68?psc=1',
		'https://amazon.com/dp/B0018OKX68',
		'https://www.amazon.com/Levis-Mens-Regular-Jeans/dp/B0018OKX68/ref=mp_s_a_1_3?keywords=levis'
	]) {
		const r = parseProductPage(new URL(link), fixture('amazon-jeans.html'));
		assert.equal(r.url, 'https://www.amazon.com/dp/B0018OKX68', link);
		assert.equal(r.price_cents, 4499, link);
	}
});

/* ------------------------------------------------ long wish lists come in pages */

import { importAmazonWishlist, nextWishlistPage } from '../src/lib/server/importer.ts';

const item = (n: number) =>
	`<li data-itemid="I${n}" data-price="${10 + n}.00" class="g-item-sortable"><img src="https://m.media-amazon.com/images/I/img${n}._SS135_.jpg"><a id="itemName_I${n}" href="/dp/B0000000${String(n).padStart(2, '0')}/?coliid=I${n}">Gift number ${n}</a></li>`;
const items = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => item(from + i)).join('\n');

test('Amazon wish list: follows every page, however Amazon points to the next one', async () => {
	const list = 'https://www.amazon.com/hz/wishlist/ls/2ABCDEFGHIJ?ref_=wl_share';
	const pages: Record<string, string> = {
		// Page 1: what the app's "view only" link opens. Ten gifts, then a hidden showMoreUrl.
		[list]: `<html><body><ul id="g-items">${items(1, 10)}</ul>
<input type="hidden" class="showMoreUrl" value="/hz/wishlist/slv/items?filter=unpurchased&amp;paginationToken=TOKEN2&amp;type=wishlist&amp;lid=2ABCDEFGHIJ&amp;ajax=true" name="showMoreUrl"></body></html>`,
		// Page 2: a fragment with a "See more" link instead.
		'https://www.amazon.com/hz/wishlist/slv/items?filter=unpurchased&paginationToken=TOKEN2&type=wishlist&lid=2ABCDEFGHIJ&ajax=true': `${items(11, 20)}
<a class="a-link-normal wl-see-more" href="/hz/wishlist/ls/2ABCDEFGHIJ?lek=KEY3&amp;type=wishlist&amp;ajax=false">See more</a>`,
		// Page 3: only a lastEvaluatedKey.
		'https://www.amazon.com/hz/wishlist/ls/2ABCDEFGHIJ?lek=KEY3&type=wishlist&ajax=false': `${items(21, 30)}<input type="hidden" name="lastEvaluatedKey" value="KEY4">`,
		// Page 4: the last few, and the end marker.
		'https://www.amazon.com/hz/wishlist/ls/2ABCDEFGHIJ?ref_=wl_share&lek=KEY4&type=wishlist&ajax=true': `${items(31, 34)}<div id="endOfListMarker"></div>`
	};
	const asked: string[] = [];
	const fetcher = (async (input: string | URL | Request) => {
		const url = String(input);
		asked.push(url);
		const body = pages[url];
		const res = new Response(body ?? 'not found', { status: body ? 200 : 404 });
		Object.defineProperty(res, 'url', { value: url });
		return res;
	}) as typeof fetch;

	const r = await importAmazonWishlist(list, fetcher);
	assert.equal(r.items.length, 34, `asked for: ${asked.join('\n')}`);
	assert.equal(r.items[0].title, 'Gift number 1');
	assert.equal(r.items[33].title, 'Gift number 34');
	assert.equal(new Set(r.items.map((i) => i.url)).size, 34);
	assert.equal(asked.length, 4);
});

test('Amazon wish list: a page that repeats what we have stops the paging', async () => {
	const list = 'https://www.amazon.com/hz/wishlist/ls/LOOP';
	const page = `${items(1, 3)}<input type="hidden" name="showMoreUrl" value="/hz/wishlist/ls/LOOP">`;
	let calls = 0;
	const fetcher = (async (input: string | URL | Request) => {
		calls++;
		const res = new Response(page, { status: 200 });
		Object.defineProperty(res, 'url', { value: String(input) });
		return res;
	}) as typeof fetch;
	const r = await importAmazonWishlist(list, fetcher);
	assert.equal(r.items.length, 3);
	assert.equal(calls, 2);
	assert.equal(nextWishlistPage('<div id="endOfListMarker"></div>', new URL(list)), null);
});

/* ------------------------------------------------ long shop names, shortened */

import { shortTitle } from '../src/lib/server/importer.ts';

test('long Amazon names are cut to what a person would call it', () => {
	const cases: [string, string][] = [
		["Levi's Men's 505 Regular Fit Jeans", "Levi's Men's 505 Regular Fit Jeans"],
		[
			'Instant Pot Duo 7-in-1 Electric Pressure Cooker, Slow Cooker, Rice Cooker, Steamer, Sauté, Yogurt Maker, Warmer & Sterilizer, Includes App With Over 800 Recipes, Stainless Steel, 6 Quart',
			'Instant Pot Duo 7-in-1 Electric Pressure Cooker'
		],
		[
			'Apple AirPods Pro (2nd Generation) Wireless Ear Buds with USB-C Charging, Up to 2X More Active Noise Cancelling Bluetooth Headphones, Transparency Mode',
			'Apple AirPods Pro (2nd Generation) Wireless Ear Buds'
		],
		['Kindle Paperwhite (16 GB) – Our fastest Kindle ever, with new 7" glare-free display and weeks of battery life – Black', 'Kindle Paperwhite (16 GB)'],
		[
			'Sony WH-1000XM5 The Best Wireless Noise Canceling Headphones with Auto Noise Canceling Optimizer, Crystal Clear Hands-Free Calling, and Alexa Voice Control, Silver',
			'Sony WH-1000XM5 The Best Wireless Noise Canceling Headphones'
		],
		['LEGO Icons Orchid Artificial Plant Building Set for Adults, Home Décor, Flower Gift Idea, 10311', 'LEGO Icons Orchid Artificial Plant Building Set for Adults'],
		[
			'Stanley Quencher H2.0 FlowState Stainless Steel Vacuum Insulated Tumbler with Lid and Straw for Water, Iced Tea or Coffee, Smoothie and More',
			'Stanley Quencher H2.0 FlowState Stainless Steel Vacuum Insulated Tumbler'
		]
	];
	for (const [full, short] of cases) assert.equal(shortTitle(full), short);
	for (const [full] of cases) assert.ok(shortTitle(full).length <= 76, full);
});

test('import keeps the full name in the notes when it shortens the title', async () => {
	const { importWithHint, guessCategory } = await import('../src/lib/server/importer.ts');
	const full = 'Instant Pot Duo 7-in-1 Electric Pressure Cooker, Slow Cooker, Rice Cooker, Steamer, Sauté, Yogurt Maker, Warmer & Sterilizer, 6 Quart';
	const r = await importWithHint({ url: 'https://www.amazon.com/dp/B00FLYWNYQ', title: `Amazon.com: ${full}`, image_url: 'https://img.example/p.jpg', price: '$89.95' });
	assert.equal(r.title, 'Instant Pot Duo 7-in-1 Electric Pressure Cooker');
	assert.equal(r.description, full);
	assert.equal(r.category_id, guessCategory(full));
});

test('Walmart: its robot check is never taken for the product', async () => {
	const { parseProductPage } = await import('../src/lib/server/importer.ts');
	const link = new URL('https://www.walmart.com/ip/Best-Choice-Products-4-5ft-Artificial-Christmas-Tree-with-Viral-Twinkling-Lights-Remote-Control-Pre-Lit-Spruce/20602962562?athAsset=eyJhdGhjcGlkIjoiMjA2MDI5NjI1NjIifQ%3D%3D&athena=true&athbdg=L1800&sid=824225c6');
	const r = parseProductPage(link, fixture('walmart-robot.html'));
	assert.equal(r.blocked, true);
	assert.ok(!/robot/i.test(r.title ?? ''), `title was ${r.title}`);
	// The name comes from the link, and the link loses its tracking tail.
	assert.match(r.title ?? '', /Christmas Tree/);
	assert.equal(r.url, 'https://www.walmart.com/ip/Best-Choice-Products-4-5ft-Artificial-Christmas-Tree-with-Viral-Twinkling-Lights-Remote-Control-Pre-Lit-Spruce/20602962562');
	assert.equal(r.store, 'Walmart');
	assert.match(r.error ?? '', /Walmart/);
});

test('Walmart: sent to /blocked, the gift keeps its own link', async () => {
	const { importProduct } = await import('../src/lib/server/importer.ts');
	const real = globalThis.fetch;
	globalThis.fetch = (async () => {
		const res = new Response(fixture('walmart-robot.html'), { status: 200, headers: { 'content-type': 'text/html' } });
		Object.defineProperty(res, 'url', { value: 'https://www.walmart.com/blocked?url=L2lwLzIwNjAyOTYyNTYy&uuid=x' });
		return res;
	}) as typeof fetch;
	try {
		const r = await importProduct('https://www.walmart.com/ip/Best-Choice-Products-Christmas-Tree/20602962562?sid=abc');
		assert.equal(r.url, 'https://www.walmart.com/ip/Best-Choice-Products-Christmas-Tree/20602962562');
		assert.equal(r.blocked, true);
		assert.equal(r.title, 'Best Choice Products Christmas Tree');
	} finally {
		globalThis.fetch = real;
	}
});

test('Elfster: a public wish list comes in with shop links, photos and prices', async () => {
	const { importElfsterList, isElfsterList, parseElfsterWishes } = await import('../src/lib/server/importer.ts');
	assert.ok(isElfsterList(new URL('https://www.elfster.com/w/someone-ab12cd/my-wishlist')));
	assert.ok(!isElfsterList(new URL('https://www.elfster.com/shop/gift-guides/359')));
	const wishes = JSON.parse(fixture('elfster-wishes.json'));
	const items = parseElfsterWishes(wishes);
	assert.equal(items.length, 4);
	// The shop's own link, never Elfster's click tracker.
	for (const i of items) assert.ok(i.url && !/elfster\.com\/v1\/links/.test(i.url), i.url);
	const belt = items.find((i) => /belt/i.test(i.title ?? ''))!;
	assert.equal(belt.price, 80);
	assert.equal(belt.currency, 'USD');
	assert.ok(items.every((i) => i.image_url?.startsWith('https://')));
	// Through the two public addresses Elfster's own site uses.
	const asked: string[] = [];
	const fetcher = (async (u: string) => {
		asked.push(u);
		if (u.includes('/v1/u/')) return new Response(fixture('elfster-list.json'), { status: 200 });
		return new Response(JSON.stringify(wishes), { status: 200 });
	}) as unknown as typeof fetch;
	const got = await importElfsterList('https://www.elfster.com/w/someone-ab12cd/my-wishlist', fetcher);
	assert.equal(got.items.length, 4);
	assert.match(asked[0], /\/v1\/u\/someone-ab12cd\/w\/my-wishlist$/);
	assert.match(asked[1], /\/v1\/wishlists\/11111111-2222-4333-8444-555555555555\/wishes/);
	// A private list: nothing, and it says so.
	const priv = await importElfsterList('https://www.elfster.com/w/someone/secret', (async () => new Response('{}', { status: 403 })) as unknown as typeof fetch);
	assert.deepEqual([priv.items.length, priv.blocked], [0, true]);
});

test('Amazon: every kind of list is read as a list, products are not', async () => {
	const { isAmazonWishlist } = await import('../src/lib/server/importer.ts');
	for (const link of [
		'https://www.amazon.com/hz/wishlist/ls/3ABCDEF?ref_=wl_share',
		'https://www.amazon.com/registries/gl/guest-view/EXAMPLE0REGISTRY',
		'https://www.amazon.com/baby-reg/someone-december-2026/EXAMPLE1BABY',
		'https://www.amazon.com/wedding/share/someone-and-someone',
		'https://www.amazon.com/gp/registry/wishlist/EXAMPLE2',
		'https://www.amazon.com/gp/aw/ls?lid=EXAMPLE3'
	])
		assert.ok(isAmazonWishlist(new URL(link)), link);
	for (const link of ['https://www.amazon.com/dp/B08N5WRWNW', 'https://www.amazon.com/Echo-Dot/dp/B08N5WRWNW?th=1', 'https://www.target.com/registry/abc'])
		assert.ok(!isAmazonWishlist(new URL(link)), link);
});

import { parseAmazonRegistry, registryGridUrl } from '../src/lib/server/importer.ts';

test('Amazon registry: reads the gift grid, skips gifts already bought', () => {
	const tile = (asin: string, title: string, bought: string, prices: string[]) =>
		`<div class="a-section gr-single-faceout gr-faceout-card"><span data-faceout-select='{"itemid":"ASIN:${asin}","producttitle":"${title}"}'></span>` +
		`<a href="/dp/${asin}?ref=x"><img class="gr-faceout-image" src="https://m.media-amazon.com/images/I/81${asin}._AC_SR180_.jpg"></a>` +
		`<h2 aria-label="${title}">${title}</h2>${prices.map((p) => `<span class="a-offscreen">${p}</span>`).join('')}` +
		`<div class="gr-faceout-registry-content"><span class="gr-faceout-purchased-quantity">${bought.split(' of ')[0]}</span> of ${bought.split(' of ')[1]} purchased</div></div>`;
	const html = [
		tile('B0AAAAAAA1', 'Heroes&#39; Feast: The Official Cookbook', '0 of 1', ['$24.99', 'List: $35.00']),
		tile('B0AAAAAAA2', 'Stand mixer', '1 of 1', ['$299.00']),
		tile('B0AAAAAAA3', 'Towel set', '1 of 2', ['List: $40.00', '$31.50'])
	].join('');
	const items = parseAmazonRegistry(html, new URL('https://www.amazon.com/wedding/guest-view/2K0OY1FINDAN'));
	assert.deepEqual(
		items.map((i) => [i.url, i.title, i.price]),
		[
			['https://www.amazon.com/dp/B0AAAAAAA1', 'Heroes\' Feast: The Official Cookbook', '$24.99'],
			['https://www.amazon.com/dp/B0AAAAAAA3', 'Towel set', '$31.50']
		]
	);
	assert.match(items[0].image_url ?? '', /m\.media-amazon\.com\/images\/I\/81B0AAAAAAA1/);
});

test('Amazon registry: where its gift grid is', () => {
	const page = new URL('https://www.amazon.com/wedding/guest-view/2K0OY1FINDAN');
	const fromPage = registryGridUrl('<script>var grPageInfo = {"guestRegistryId":"2K0OY1FINDAN","eventType":"wedding"}</script>', page);
	assert.equal(fromPage?.pathname, '/registries/gl/widget/product-grid-container/2K0OY1FINDAN');
	assert.equal(fromPage?.searchParams.get('eventType'), 'wedding');
	assert.equal(registryGridUrl('', page)?.searchParams.get('eventType'), 'wedding');
	assert.equal(registryGridUrl('', new URL('https://www.amazon.com/hz/wishlist/ls/ABC')), null);
});

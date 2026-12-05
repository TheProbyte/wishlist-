import type { ImportResult } from '../types';

/**
 * Turns a product URL from any shop into title, image, price and specifics.
 *
 * Order of attempts, each filling whatever the previous ones left empty:
 *   1. Shop adapter (Amazon; Walmart's tidy links)
 *   2. schema.org Product data (JSON-LD), which most shops publish for Google
 *   3. Open Graph / product meta tags
 *   4. Plain <title> and the URL itself
 *
 * Nothing here throws for a bad page: the caller always gets a result it can show
 * in the editor, with `ok: false` when nothing useful was found.
 */

const MAX_BYTES = 3_000_000;
const TIMEOUT_MS = 12_000;

const BROWSER_HEADERS: Record<string, string> = {
	'user-agent':
		'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
	accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
	'accept-language': 'en-US,en;q=0.9'
};

export function normaliseUrl(input: string): URL | null {
	let raw = input.trim();
	// Pull the first link out of pasted text like "Check this out https://..."
	const found = raw.match(/https?:\/\/[^\s<>"']+/i);
	if (found) raw = found[0];
	else if (/^[\w-]+(\.[\w-]+)+(\/|$)/.test(raw)) raw = 'https://' + raw;
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return null;
	}
	if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
	if (isPrivateHost(url.hostname)) return null;
	return url;
}

function isPrivateHost(host: string): boolean {
	const h = host.toLowerCase().replace(/^\[|\]$/g, '');
	if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
	if (!h.includes('.') && !h.includes(':')) return true;
	if (h.includes(':')) return true; // IPv6 literals: not needed for shops, so refuse them all
	const v4 = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
	if (v4) {
		const [a, b] = [Number(v4[1]), Number(v4[2])];
		if (a === 10 || a === 127 || a === 0 || a >= 224) return true;
		if (a === 169 && b === 254) return true;
		if (a === 172 && b >= 16 && b <= 31) return true;
		if (a === 192 && b === 168) return true;
		if (a === 100 && b >= 64 && b <= 127) return true;
	}
	return false;
}

export async function importProduct(input: string): Promise<ImportResult> {
	const url = normaliseUrl(input);
	if (!url) return empty(input, 'That doesn’t look like a web link.');

	let res: Response;
	try {
		res = await fetch(url.toString(), {
			headers: BROWSER_HEADERS,
			redirect: 'follow',
			signal: AbortSignal.timeout(TIMEOUT_MS)
		});
	} catch {
		const r = baseResult(url);
		r.error = 'The shop didn’t respond in time.';
		return finish(r, url);
	}

	// Short links (a.co, amzn.to, bit.ly) only become a product URL after redirects. A shop that
	// sends the server to its robot check instead (Walmart's /blocked) keeps the gift's own link.
	let finalUrl = url;
	let walled = false;
	try {
		if (res.url) {
			const landed = new URL(res.url);
			if (isBotWallUrl(landed)) walled = true;
			else finalUrl = landed;
		}
	} catch {
		/* keep the original */
	}

	if ((res.headers.get('content-type') ?? '').startsWith('image/')) {
		const r = baseResult(finalUrl);
		r.image_url = finalUrl.toString();
		r.images = [r.image_url];
		r.ok = true;
		return r;
	}

	const html = await readCapped(res).catch(() => '');
	if (walled) {
		const r = baseResult(finalUrl);
		r.blocked = true;
		return finish(r, finalUrl);
	}
	return parseProductPage(finalUrl, html, { status: res.status });
}

/** Where shops send robots they won't serve: Walmart's /blocked, Amazon's captcha. */
function isBotWallUrl(url: URL): boolean {
	return (isWalmart(url) && /^\/blocked\b/i.test(url.pathname)) || /validateCaptcha|\/captcha\b/i.test(url.pathname);
}

/** The parsing half of the importer: no network, so it can be tested with saved pages. */
export function parseProductPage(url: URL, html: string, opts: { status?: number } = {}): ImportResult {
	const result = baseResult(url);
	const status = opts.status ?? 200;
	if (status === 403 || status === 429 || status === 503) result.blocked = true;

	if ((isAmazon(url) && isAmazonBotWall(html)) || isPerimeterXWall(html)) {
		result.blocked = true;
		return finish(result, url);
	}
	if (isAmazon(url)) fillFromAmazon(result, html, url);
	fillFromJsonLd(result, html, url);
	fillFromMeta(result, html, url);
	fillFromTitleTag(result, html);
	return finish(result, url);
}

function baseResult(url: URL): ImportResult {
	const amazon = isAmazon(url);
	const result = empty((amazon ? amazonCanonical(url) : isWalmart(url) ? walmartCanonical(url) : stripTracking(url)).toString());
	result.store = storeName(url);
	if (amazon) result.currency = amazonCurrency(url.hostname);
	fillFromUrl(result, url);
	return result;
}

function empty(url: string, error?: string): ImportResult {
	return {
		ok: false,
		blocked: false,
		url,
		store: null,
		title: null,
		description: null,
		image_url: null,
		images: [],
		price_cents: null,
		currency: null,
		availability: 'unknown',
		specifics: [],
		category_id: null,
		error
	};
}

const BLOCK_TITLES =
	/^(access denied|just a moment|attention required|are you a (human|robot)|robot or human|robot check|security check|captcha|page not found|404|403|forbidden|error|sorry!?|pardon our interruption)\b/i;

function finish(r: ImportResult, original: URL): ImportResult {
	// Bot walls and error pages still have a <title>; don't mistake them for a product.
	if (r.title && BLOCK_TITLES.test(r.title)) {
		r.blocked = true;
		r.title = null;
		r.description = null;
	}
	// The page couldn't be read: shops like Amazon put a readable name in the path.
	if (!r.title) r.title = titleFromSlug(original);
	if (r.description) r.description = clip(r.description, 600);
	if (r.title) setNames(r, tidyTitle(r.title, r.store));
	else r.category_id = null;
	r.images = [...new Set(r.images.filter(Boolean))].slice(0, 8);
	if (!r.image_url && r.images.length) r.image_url = r.images[0];
	r.ok = Boolean(r.title && (r.image_url || r.price_cents != null));
	if (r.blocked && !r.error)
		r.error =
			r.store === 'Walmart'
				? 'Walmart doesn’t let our server read its pages, so the name comes from the link. Add the price and a photo here, or open the gift on Walmart and use the “Add to The Giver” bookmark: it reads the page on your screen.'
				: `${r.store ?? 'The shop'} blocked the automatic lookup. Fill in what’s missing, or try again in a minute.`;
	return r;
}

async function readCapped(res: Response): Promise<string> {
	if (!res.body) return '';
	const reader = res.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	while (total < MAX_BYTES) {
		const { done, value } = await reader.read();
		if (done) break;
		chunks.push(value);
		total += value.length;
	}
	reader.cancel().catch(() => {});
	const all = new Uint8Array(total);
	let off = 0;
	for (const c of chunks) {
		all.set(c.subarray(0, Math.min(c.length, total - off)), off);
		off += c.length;
		if (off >= total) break;
	}
	return new TextDecoder('utf-8', { fatal: false }).decode(all);
}

/* ---------------------------------------------------------------- Walmart */

function isWalmart(url: URL): boolean {
	return /(^|\.)walmart\.(com|ca)$/i.test(url.hostname);
}

/** A Walmart product link without its tracking tail: /ip/<name>/<item number>. */
function walmartCanonical(url: URL): URL {
	const m = url.pathname.match(/^\/ip\/(?:([^/]+)\/)?(\d+)/i);
	if (!m) return stripTracking(url);
	return new URL(`https://${url.hostname}/ip/${m[1] ? `${m[1]}/` : ''}${m[2]}`);
}

/** PerimeterX's "Robot or human?" page (Walmart and others), served instead of the product. */
function isPerimeterXWall(html: string): boolean {
	return /px-captcha/i.test(html) && /<title>\s*Robot or human/i.test(html);
}

/* ---------------------------------------------------------------- Amazon */

function isAmazon(url: URL): boolean {
	return /(^|\.)amazon\.[a-z.]+$/i.test(url.hostname) || /(^|\.)amzn\.(to|eu|asia)$/i.test(url.hostname) || url.hostname === 'a.co';
}

function amazonAsin(url: URL): string | null {
	const m = url.pathname.match(/\/(?:dp|gp\/product|gp\/aw\/d|exec\/obidos\/asin|o\/asin)\/([A-Z0-9]{10})/i);
	return m ? m[1].toUpperCase() : null;
}

function amazonCanonical(url: URL): URL {
	const asin = amazonAsin(url);
	if (!asin || !/amazon\./i.test(url.hostname)) return url;
	return new URL(`https://${url.hostname.replace(/^(?!www\.)/, 'www.')}/dp/${asin}`);
}

function amazonCurrency(host: string): string {
	const h = host.toLowerCase();
	if (h.endsWith('.co.uk')) return 'GBP';
	if (/\.(de|fr|it|es|nl|ie|be)$/.test(h)) return 'EUR';
	if (h.endsWith('.ca')) return 'CAD';
	if (h.endsWith('.com.au')) return 'AUD';
	if (h.endsWith('.co.jp')) return 'JPY';
	if (h.endsWith('.in')) return 'INR';
	if (h.endsWith('.com.mx')) return 'MXN';
	return 'USD';
}

function isAmazonBotWall(html: string): boolean {
	return (
		/validateCaptcha|Enter the characters you see below|api-services-support@amazon\.com|To discuss automated access/i.test(html) ||
		(html.length < 15000 && !/productTitle/.test(html))
	);
}

const AMAZON_DIMENSIONS: Record<string, string> = {
	size: 'Size',
	color: 'Colour',
	style: 'Style',
	fit_type: 'Fit',
	pattern: 'Pattern',
	material_type: 'Material',
	configuration: 'Configuration',
	edition: 'Edition',
	platform_for_display: 'Platform',
	item_package_quantity: 'Pack size',
	flavor: 'Flavour',
	scent: 'Scent'
};

function fillFromAmazon(r: ImportResult, html: string, base: URL) {
	const title = html.match(/id=["']productTitle["'][^>]*>([\s\S]*?)<\/span>/i);
	if (title) r.title ||= text(title[1]);

	// Price: the "price to pay" block is the one shown in the buy box.
	const blocks = [
		/class=["'][^"']*priceToPay[^"']*["'][\s\S]{0,400}?class=["']a-offscreen["']>([^<]+)</i,
		/id=["']corePrice(?:Display_desktop)?_feature_div["'][\s\S]{0,1500}?class=["']a-offscreen["']>([^<]+)</i,
		/id=["']apex_desktop["'][\s\S]{0,2000}?class=["']a-offscreen["']>([^<]+)</i,
		/id=["']priceblock_(?:ourprice|dealprice|saleprice)["'][^>]*>([^<]+)</i,
		/class=["']a-offscreen["']>([^<]*\d[^<]*)</i
	];
	for (const re of blocks) {
		const m = html.match(re);
		const p = m && parsePrice(text(m[1]));
		if (p) {
			r.price_cents ??= p.cents;
			if (p.currency) r.currency = p.currency;
			break;
		}
	}

	const hires = html.match(/data-old-hires=["'](https:[^"']+)["']/i);
	if (hires) r.images.push(hires[1]);
	const dyn = html.match(/data-a-dynamic-image=["']([^"']+)["']/i);
	if (dyn) {
		const map = safeParse<Record<string, number[]>>(decode(dyn[1]));
		if (map) {
			const sorted = Object.entries(map).sort((a, b) => b[1][0] * b[1][1] - a[1][0] * a[1][1]);
			for (const [src] of sorted) r.images.push(src);
		}
	}
	const landing = html.match(/id=["']landingImage["'][^>]*src=["'](https:[^"']+)["']/i);
	if (landing) r.images.push(landing[1]);
	for (const m of html.matchAll(/"hiRes":"(https:[^"]+)"/g)) r.images.push(m[1]);
	r.images = r.images.map((s) => absolute(s, base)).filter((s): s is string => !!s);

	// Selected variant: Amazon shows the chosen size/colour next to each dimension.
	const seen = new Set<string>();
	const add = (dim: string, value: string) => {
		const label = AMAZON_DIMENSIONS[dim.toLowerCase()] ?? titleCase(dim.replace(/_/g, ' '));
		const v = text(value).replace(/^:\s*/, '');
		if (!v || seen.has(label) || v.length > 60 || /^select$/i.test(v)) return;
		seen.add(label);
		r.specifics.push({ label, value: v });
	};
	for (const m of html.matchAll(/inline-twister-expanded-dimension-text-(\w+?)_name["'][^>]*>([^<]+)</g)) add(m[1], m[2]);
	for (const m of html.matchAll(/id=["']variation_(\w+?)_name["'][\s\S]{0,600}?class=["']selection["'][^>]*>([^<]+)</g))
		add(m[1], m[2]);
	for (const m of html.matchAll(/id=["']inline-twister-row-(\w+?)_name["'][\s\S]{0,800}?class=["'][^"']*a-text-bold[^"']*["'][^>]*>([^<]+)</g))
		add(m[1], m[2]);

	// Stock: Amazon pages carry hidden "outOfStock" templates and other sellers' "Currently
	// unavailable" text even for items that are in stock, so a buy button wins, and only the
	// main availability line can mark an item as sold out.
	const canBuy = /id=["'](?:add-to-cart-button|buy-now-button)["']/i.test(html);
	const availability = html.match(/<div[^>]*id=["']availability["'][^>]*>([\s\S]{0,1500}?)<\/div>/i);
	const availabilityText = availability ? text(availability[1]) : '';
	if (canBuy) r.availability = 'in_stock';
	else if (/currently unavailable|out of stock|temporarily out/i.test(availabilityText)) r.availability = 'out_of_stock';
	else if (/\bin stock\b|only \d+ left/i.test(availabilityText)) r.availability = 'in_stock';

	const desc = html.match(/id=["']feature-bullets["'][\s\S]*?<ul[^>]*>([\s\S]*?)<\/ul>/i);
	if (desc) {
		const bullets = [...desc[1].matchAll(/<span class=["']a-list-item["'][^>]*>([\s\S]*?)<\/span>/g)]
			.map((b) => text(b[1]))
			.filter(Boolean)
			.slice(0, 4);
		if (bullets.length) r.description ||= bullets.join(' · ');
	}
}

/* ---------------------------------------------------------------- JSON-LD */

type Json = Record<string, unknown>;

function fillFromJsonLd(r: ImportResult, html: string, base: URL) {
	const products: Json[] = [];
	for (const m of html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
		const data = safeParse<unknown>(m[1].trim());
		if (data) collectProducts(data, products);
	}
	if (!products.length) return;
	// Prefer a real Product over a ProductGroup.
	products.sort((a, b) => Number(isType(b, 'Product')) - Number(isType(a, 'Product')));
	const p = products[0];

	if (typeof p.name === 'string') r.title ||= text(p.name);
	if (typeof p.description === 'string') r.description ||= text(p.description);
	for (const img of toArray(p.image)) {
		const src = typeof img === 'string' ? img : typeof (img as Json)?.url === 'string' ? ((img as Json).url as string) : null;
		const abs = src && absolute(src, base);
		if (abs) r.images.push(abs);
	}

	let offers = toArray(p.offers).filter((o): o is Json => typeof o === 'object' && o !== null);
	if (!offers.length && isType(p, 'ProductGroup')) {
		const variant = toArray(p.hasVariant).find((v) => typeof v === 'object' && v && (v as Json).offers) as Json | undefined;
		if (variant) offers = toArray(variant.offers) as Json[];
	}
	const offer = offers[0];
	if (offer) {
		const spec = (offer.priceSpecification as Json) ?? {};
		const priceRaw = offer.price ?? offer.lowPrice ?? spec.price;
		const cur = (offer.priceCurrency ?? spec.priceCurrency) as string | undefined;
		if (r.price_cents == null && priceRaw != null) {
			const parsed = typeof priceRaw === 'number' ? { cents: Math.round(priceRaw * 100), currency: null } : parsePrice(String(priceRaw));
			if (parsed) r.price_cents = parsed.cents;
		}
		if (cur && /^[A-Z]{3}$/.test(cur) && r.currency == null) r.currency = cur;
		if (r.availability === 'unknown' && typeof offer.availability === 'string') {
			r.availability = /InStock|LimitedAvailability|OnlineOnly|PreOrder/i.test(offer.availability)
				? 'in_stock'
				: /OutOfStock|SoldOut|Discontinued/i.test(offer.availability)
					? 'out_of_stock'
					: 'unknown';
		}
	}
	// Variant attributes some shops include on the product itself.
	const add = (label: string, v: unknown) => {
		if (typeof v === 'string' && v.trim() && !r.specifics.some((s) => s.label === label)) r.specifics.push({ label, value: text(v) });
	};
	add('Size', p.size);
	add('Colour', p.color);
	add('Material', p.material);
}

function collectProducts(node: unknown, out: Json[]) {
	if (Array.isArray(node)) return node.forEach((n) => collectProducts(n, out));
	if (!node || typeof node !== 'object') return;
	const obj = node as Json;
	if (isType(obj, 'Product') || isType(obj, 'ProductGroup')) out.push(obj);
	if (obj['@graph']) collectProducts(obj['@graph'], out);
	if (obj.mainEntity) collectProducts(obj.mainEntity, out);
}

function isType(obj: Json, type: string): boolean {
	const t = obj['@type'];
	return Array.isArray(t) ? t.includes(type) : t === type;
}

/* ---------------------------------------------------------------- meta tags */

function fillFromMeta(r: ImportResult, html: string, base: URL) {
	const meta = new Map<string, string>();
	for (const m of html.matchAll(/<meta\s[^>]*>/gi)) {
		const attrs = parseAttrs(m[0]);
		const key = (attrs.property ?? attrs.name ?? attrs.itemprop ?? '').toLowerCase();
		const content = attrs.content;
		if (key && content != null && !meta.has(key)) meta.set(key, decode(content));
	}
	const get = (...keys: string[]) => keys.map((k) => meta.get(k)).find((v) => v && v.trim());

	r.title ||= get('og:title', 'twitter:title') ?? null;
	r.description ||= get('og:description', 'description', 'twitter:description') ?? null;
	const site = get('og:site_name');
	if (site && site.length < 40) r.store = site;
	const img = get('og:image:secure_url', 'og:image', 'twitter:image', 'twitter:image:src', 'image');
	const abs = img && absolute(img, base);
	if (abs) r.images.push(abs);

	if (r.price_cents == null) {
		const amount = get('product:price:amount', 'og:price:amount', 'price', 'twitter:data1');
		const p = amount && parsePrice(amount);
		if (p) {
			r.price_cents = p.cents;
			r.currency ??= p.currency;
		}
	}
	const cur = get('product:price:currency', 'og:price:currency', 'pricecurrency');
	if (cur && /^[A-Z]{3}$/i.test(cur) && r.currency == null) r.currency = cur.toUpperCase();
	const avail = get('product:availability', 'og:availability', 'availability');
	if (avail && r.availability === 'unknown') {
		if (/in ?stock|instock|available/i.test(avail) && !/out|unavailable/i.test(avail)) r.availability = 'in_stock';
		else if (/out ?of ?stock|oos|unavailable|sold/i.test(avail)) r.availability = 'out_of_stock';
	}
}

function fillFromTitleTag(r: ImportResult, html: string) {
	if (r.title) return;
	const t = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
	if (t) r.title = text(t[1]) || null;
}

/** Amazon and many shops put a readable slug in the path; use it when the page can't be read. */
function fillFromUrl(r: ImportResult, url: URL) {
	const params = url.searchParams;
	const size = params.get('size') ?? params.get('Size');
	const colour = params.get('color') ?? params.get('colour') ?? params.get('Color');
	if (size && size.length < 30) r.specifics.push({ label: 'Size', value: size });
	if (colour && colour.length < 30) r.specifics.push({ label: 'Colour', value: colour });
}

function titleFromSlug(url: URL): string | null {
	const parts = url.pathname.split('/').filter(Boolean);
	const dp = parts.findIndex((p) => /^(dp|gp)$/i.test(p));
	const slug = dp > 0 ? parts[dp - 1] : parts.filter((p) => /[a-z].*-.*[a-z]/i.test(p)).pop();
	if (!slug || slug.length < 6) return null;
	return decodeURIComponent(slug)
		.replace(/\.(html?|php|aspx?)$/i, '')
		.replace(/[-_+]+/g, ' ')
		.replace(/\b\w/g, (c) => c.toUpperCase())
		.replace(/(?<=\S )(A|An|And|As|At|By|For|In|Of|On|Or|The|To|With)(?= )/g, (w) => w.toLowerCase())
		.trim();
}

/* ---------------------------------------------------------------- helpers */

export function parsePrice(raw: string): { cents: number; currency: string | null } | null {
	const s = raw.replace(/ /g, ' ').trim();
	if (!s) return null;
	let currency: string | null = null;
	const code = s.match(/\b(USD|GBP|EUR|CAD|AUD|JPY|INR|MXN|NZD|CHF|SEK|NOK|DKK)\b/i);
	if (code) currency = code[1].toUpperCase();
	else if (/C\$|CA\$/.test(s)) currency = 'CAD';
	else if (/A\$|AU\$/.test(s)) currency = 'AUD';
	else if (/£/.test(s)) currency = 'GBP';
	else if (/€/.test(s)) currency = 'EUR';
	else if (/¥|￥/.test(s)) currency = 'JPY';
	else if (/₹/.test(s)) currency = 'INR';
	else if (/\$/.test(s)) currency = 'USD';

	const num = s.match(/\d[\d.,\s']*/);
	if (!num) return null;
	let n = num[0].replace(/[\s']/g, '').replace(/[.,]$/, '');
	const lastDot = n.lastIndexOf('.');
	const lastComma = n.lastIndexOf(',');
	if (lastDot > -1 && lastComma > -1) {
		// Whichever comes last is the decimal separator.
		n = lastComma > lastDot ? n.replace(/\./g, '').replace(',', '.') : n.replace(/,/g, '');
	} else if (lastComma > -1) {
		n = /,\d{1,2}$/.test(n) ? n.replace(/,(?=\d{1,2}$)/, '.').replace(/,/g, '') : n.replace(/,/g, '');
	} else if ((n.match(/\./g) ?? []).length > 1) {
		n = n.replace(/\.(?=.*\.)/g, '');
	}
	const value = Number(n);
	if (!Number.isFinite(value) || value <= 0 || value > 10_000_000) return null;
	return { cents: Math.round(value * 100), currency };
}

function stripTracking(url: URL): URL {
	const u = new URL(url.toString());
	for (const key of [...u.searchParams.keys()]) {
		if (/^(utm_|fbclid|gclid|gbraid|wbraid|mc_|_ga|ref$|ref_|srsltid|igshid|si$|spm$)/i.test(key)) u.searchParams.delete(key);
	}
	u.hash = '';
	return u;
}

const STORE_NAMES: Record<string, string> = {
	amazon: 'Amazon',
	amzn: 'Amazon',
	ebay: 'eBay',
	etsy: 'Etsy',
	target: 'Target',
	walmart: 'Walmart',
	bestbuy: 'Best Buy',
	nike: 'Nike',
	adidas: 'adidas',
	ikea: 'IKEA',
	hm: 'H&M',
	zara: 'Zara',
	uniqlo: 'Uniqlo',
	levi: 'Levi’s',
	apple: 'Apple',
	lego: 'LEGO',
	sephora: 'Sephora',
	ulta: 'Ulta',
	wayfair: 'Wayfair',
	costco: 'Costco',
	homedepot: 'The Home Depot',
	lowes: 'Lowe’s',
	nordstrom: 'Nordstrom',
	macys: 'Macy’s',
	asos: 'ASOS',
	johnlewis: 'John Lewis',
	argos: 'Argos',
	steampowered: 'Steam',
	bookshop: 'Bookshop.org',
	barnesandnoble: 'Barnes & Noble',
	kohls: 'Kohl’s',
	gap: 'Gap',
	oldnavy: 'Old Navy',
	rei: 'REI',
	patagonia: 'Patagonia',
	newegg: 'Newegg',
	aliexpress: 'AliExpress',
	temu: 'Temu',
	shein: 'SHEIN'
};

export function storeName(url: URL): string {
	const host = url.hostname.replace(/^(www|m|smile|shop|store)\./i, '');
	const parts = host.split('.');
	// Drop public suffixes like .co.uk / .com.au
	let core = parts.length > 2 && /^(co|com|org|net)$/.test(parts[parts.length - 2]) ? parts[parts.length - 3] : parts[parts.length - 2] ?? parts[0];
	if (url.hostname === 'a.co') core = 'amazon';
	return STORE_NAMES[core.toLowerCase()] ?? core.charAt(0).toUpperCase() + core.slice(1);
}

function tidyTitle(title: string, store: string | null): string {
	let t = text(title);
	// "Product name | Store" / "Product name - Store" / "Amazon.com: Product name"
	t = t.replace(/^Amazon\.[a-z.]+\s*:\s*/i, '');
	t = t.replace(/\s*:\s*(Amazon\.[a-z.]+|[^:]{0,40})\s*$/i, (m, s: string) =>
		/amazon|clothing|shoes|jewelry|electronics|books|home|kitchen|toys|games|beauty/i.test(s) ? '' : m
	);
	if (store) {
		const esc = store.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
		t = t.replace(new RegExp(`\\s*[|–—-]\\s*${esc}(\\.[a-z.]+)?\\s*$`, 'i'), '');
		t = t.replace(new RegExp(`^${esc}\\s*[|:–—-]\\s*`, 'i'), '');
	}
	return clip(t, 200);
}

/**
 * A shop's product name, cut down to what a person would call it. Amazon names run to 200
 * characters of features ("…Headphones with Auto Noise Canceling Optimizer, Crystal Clear…").
 * In order, it cuts at: a dash or bar between parts, then the first comma, then "with" / "for" /
 * "featuring", and finally at a word boundary. Short names are left alone; brackets that are part
 * of the name, like "(2nd Generation)", are kept.
 */
export function shortTitle(full: string): string {
	let t = full.replace(/\s+/g, ' ').trim();
	if (t.length <= 58) return t;
	const cut = (re: RegExp, min: number) => {
		const m = re.exec(t);
		if (m && m.index >= min) t = t.slice(0, m.index).trim();
	};
	cut(/\s[|–—]\s|\s-\s/, 12);
	if (t.length > 58) cut(/,\s/, 18);
	if (t.length > 58) cut(/\s(?:with|for|featuring|includes?|including|compatible with|perfect for|great for|designed for)\s/i, 22);
	if (t.length > 76) {
		t = t.slice(0, 76);
		t = t.slice(0, t.lastIndexOf(' ') > 30 ? t.lastIndexOf(' ') : 76);
	}
	// No dangling joiners or half-open brackets at the end.
	t = t.replace(/[\s,;:&+/-]+$/, '').replace(/\s+(and|or|with|for|in|of|the|a|an|to|by)$/i, '');
	const open = (t.match(/\(/g) ?? []).length - (t.match(/\)/g) ?? []).length;
	if (open > 0) t = t.slice(0, t.lastIndexOf('(')).trim();
	return t.length >= 6 ? t : full.slice(0, 70).trim();
}

/** Set a result's name: the short one as the title, the full one kept at the top of the notes. */
function setNames(r: ImportResult, full: string) {
	r.category_id = guessCategory(full);
	const short = shortTitle(full);
	r.title = short;
	if (short !== full) r.description = clip(r.description && !r.description.startsWith(full) ? `${full}\n\n${r.description}` : full, 900);
}

const CATEGORY_WORDS: [string, RegExp][] = [
	['cat_shoes', /\b(shoes?|sneakers?|trainers?|runners?|boots?|sandals?|loafers?|heels|slippers?|cleats|running shoe)\b/i],
	[
		'cat_clothes',
		/\b(jeans|shirt|t-shirt|tee|hoodie|sweater|jumper|jacket|coat|dress|skirt|pants|trousers|shorts|leggings|socks|cardigan|blouse|pajamas?|pyjamas?|joggers|sweatpants|underwear|bra|scarf|beanie|hat|cap|gloves|vest|polo|parka|fleece)\b/i
	],
	['cat_books', /\b(book|novel|paperback|hardcover|hardback|kindle edition|audiobook|box set|cookbook)\b/i],
	[
		'cat_tech',
		/\b(headphones?|earbuds?|airpods|laptop|tablet|ipad|iphone|phone|smartwatch|watch|camera|speaker|monitor|keyboard|mouse|charger|usb|bluetooth|wireless|tv|television|console|ssd|router|kindle|echo|drone|projector|gpu|cpu)\b/i
	],
	['cat_games', /\b(lego|toy|puzzle|board game|card game|playstation|ps5|xbox|nintendo|switch|video game|plush|action figure)\b/i],
	['cat_beauty', /\b(perfume|cologne|fragrance|lipstick|mascara|serum|moisturi[sz]er|skincare|makeup|foundation|shampoo|conditioner|nail polish|eau de)\b/i],
	['cat_jewelry', /\b(necklace|bracelet|earrings?|ring|pendant|jewelry|jewellery|anklet|cufflinks)\b/i],
	[
		'cat_home',
		/\b(blanket|pillow|candle|mug|lamp|rug|sheets|duvet|towel|vase|cookware|pan|knife|kitchen|furniture|chair|desk|shelf|plant|frame|throw|diffuser|air fryer|blender|coffee maker|espresso)\b/i
	],
	['cat_exp', /\b(tickets?|concert|experience|class|lesson|voucher|gift card|subscription|membership)\b/i]
];

export function guessCategory(title: string): string | null {
	for (const [id, re] of CATEGORY_WORDS) if (re.test(title)) return id;
	return null;
}

function parseAttrs(tag: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const m of tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) out[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? '';
	return out;
}

function absolute(src: string, base: URL): string | null {
	try {
		const u = new URL(decode(src).trim(), base);
		return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null;
	} catch {
		return null;
	}
}

function safeParse<T>(s: string): T | null {
	try {
		return JSON.parse(s) as T;
	} catch {
		// Some shops leave raw newlines or trailing commas in JSON-LD.
		try {
			return JSON.parse(s.replace(/[\n\r\t]+/g, ' ').replace(/,\s*([}\]])/g, '$1')) as T;
		} catch {
			return null;
		}
	}
}

function toArray(v: unknown): unknown[] {
	return v == null ? [] : Array.isArray(v) ? v : [v];
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'", rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', ndash: '–', mdash: '—', hellip: '…', trade: '™', reg: '®', copy: '©' };

function decode(s: string): string {
	return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, e: string) => {
		if (e[0] === '#') {
			const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
			return Number.isFinite(code) ? String.fromCodePoint(code) : m;
		}
		return ENTITIES[e.toLowerCase()] ?? m;
	});
}

function text(html: string): string {
	return decode(html.replace(/<[^>]+>/g, ' '))
		.replace(/\s+/g, ' ')
		.trim();
}

function clip(s: string, n: number): string {
	return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s;
}

function titleCase(s: string): string {
	return s.replace(/\b\w/g, (c) => c.toUpperCase());
}


/* ------------------------------------------------- details read in the browser */

/** What the bookmark button (or a share) already read from the page. */
export interface ImportHint {
	url?: string;
	title?: string | null;
	image_url?: string | null;
	price?: string | number | null;
	currency?: string | null;
	specifics?: { label: string; value: string }[];
}

/**
 * Build a result from details read in the person's own browser, filling any gaps from the
 * server-side fetch. Shops can't block this, since it's their page in their browser.
 */
export async function importWithHint(hint: ImportHint, fetchGaps = true): Promise<ImportResult> {
	const url = hint.url ? normaliseUrl(hint.url) : null;
	const price = hint.price == null || hint.price === '' ? null : typeof hint.price === 'number' ? { cents: Math.round(hint.price * 100), currency: null } : parsePrice(String(hint.price));
	const complete = Boolean(hint.title && hint.image_url && price);
	const r = url && !complete && fetchGaps ? await importProduct(url.toString()) : url ? baseResult(url) : empty('');
	if (hint.title) setNames(r, tidyTitle(String(hint.title), r.store));
	if (hint.image_url && /^https?:\/\//.test(hint.image_url)) {
		r.image_url = hint.image_url;
		r.images = [hint.image_url, ...r.images.filter((i) => i !== hint.image_url)];
	}
	if (price) {
		r.price_cents = price.cents;
		r.currency = (hint.currency && /^[A-Z]{3}$/.test(hint.currency) ? hint.currency : null) ?? price.currency ?? r.currency ?? 'USD';
	}
	for (const s of hint.specifics ?? []) {
		if (s?.label && s?.value && !r.specifics.some((x) => x.label === s.label)) r.specifics.push({ label: String(s.label).slice(0, 40), value: String(s.value).slice(0, 120) });
	}
	if (!hint.title) r.category_id = r.category_id ?? guessCategory(r.title ?? '');
	r.blocked = r.blocked && !complete;
	if (!r.title && url) r.title = titleFromSlug(url);
	r.ok = Boolean(r.title && (r.image_url || r.price_cents != null));
	if (r.ok) r.error = undefined;
	return r;
}

/* ------------------------------------------------------------ Amazon wish lists */

export function isAmazonWishlist(url: URL): boolean {
	return (
		isAmazon(url) &&
		// Wish lists, gift lists, and baby and wedding registries.
		(/\/(hz\/wishlist|gp\/registry|registries|registry|baby-reg|wedding|gp\/aw\/ls|wishlist)\b/i.test(url.pathname) || url.searchParams.has('lid'))
	);
}

/**
 * Amazon's app shares short links (a.co, amzn.to, amzn.eu). Follow one to see where it really
 * goes, one hop at a time: we stop at the first real Amazon address (a product or a wish list),
 * so if Amazon then bounces our server to its robot check, we still know what was shared.
 */
export async function resolveShortLink(input: string, fetcher: typeof fetch = fetch): Promise<string> {
	const start = normaliseUrl(input);
	if (!start || !isShortLink(start)) return input;
	let url = start;
	for (let hop = 0; hop < 6; hop++) {
		let res: Response;
		try {
			res = await fetcher(url.toString(), { headers: BROWSER_HEADERS, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
		} catch {
			break;
		}
		res.body?.cancel().catch(() => {});
		const location = res.headers.get('location');
		if (res.status < 300 || res.status >= 400 || !location) {
			// Some fetchers follow redirects anyway: take wherever it ended up, if that's real.
			const landed = res.url ? normaliseUrl(res.url) : null;
			if (landed && !isShortLink(landed) && isRealAmazonPage(landed)) return landed.toString();
			break;
		}
		let next: URL;
		try {
			next = new URL(location, url);
		} catch {
			break;
		}
		if (isRealAmazonPage(next)) return next.toString();
		url = next;
	}
	return url === start ? input : url.toString();
}

function isShortLink(url: URL): boolean {
	return /^(a\.co|amzn\.(to|eu|asia|com))$/i.test(url.hostname);
}

/** An Amazon address that says what it is: a product or a wish list / registry (not a robot check). */
function isRealAmazonPage(url: URL): boolean {
	if (!isAmazon(url) || isShortLink(url)) return false;
	if (/validateCaptcha|\/errors\/|\/ap\/signin/i.test(url.pathname)) return false;
	return !!amazonAsin(url) || isAmazonWishlist(url);
}

/**
 * Read the items off an Amazon wish list page. Amazon's markup varies (attribute order, which
 * links carry the title), so each item is cut out by its data-itemid and read loosely.
 */
export function parseAmazonWishlist(html: string, base: URL): ImportHint[] {
	const out: ImportHint[] = [];
	const starts = [...html.matchAll(/<li\b[^>]*\bdata-itemid=["'][^"']+["'][^>]*>/gi)];
	starts.forEach((m, i) => {
		const chunk = html.slice(m.index!, starts[i + 1]?.index ?? Math.min(html.length, m.index! + 40000));
		const liAttrs = parseAttrs(m[0]);
		// The item's name link: id="itemName_…", else the first product link with a title.
		const links = [...chunk.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)].map((a) => ({ attrs: parseAttrs(a[0].slice(0, a[0].indexOf('>') + 1)), inner: a[1] }));
		const named =
			links.find((l) => /^itemName_/i.test(l.attrs.id ?? '')) ??
			links.find((l) => /\/(dp|gp\/product)\//.test(l.attrs.href ?? '') && (l.attrs.title || text(l.inner))) ??
			null;
		if (!named?.attrs.href) return;
		// The visible name is usually the full one; the title attribute is sometimes cut short.
		const shown = text(named.inner);
		const attr = decode(named.attrs.title ?? '').trim();
		const title = shown.length >= attr.length ? shown : attr;
		if (!title) return;
		const img = photoIn(chunk);
		const dataPrice = Number(liAttrs['data-price']);
		const offscreen = chunk.match(/class=["']a-offscreen["'][^>]*>([^<]+)</i);
		out.push({
			url: absolute(named.attrs.href, base) ?? undefined,
			title: decode(title),
			image_url: img,
			price: Number.isFinite(dataPrice) && dataPrice > 0 ? dataPrice : offscreen ? text(offscreen[1]) : null,
			currency: amazonCurrency(base.hostname)
		});
	});
	return out.length ? out : parseProductTiles(html, base);
}

/**
 * The product photo in a piece of Amazon HTML. Pictures are lazy-loaded (the real address sits
 * in srcset or data-* until shown), and badges or icons aren't product photos.
 */
function photoIn(html: string): string | null {
	const urls: string[] = [];
	for (const m of html.matchAll(/<img\b[^>]*>/gi)) {
		const a = parseAttrs(m[0]);
		const set = a.srcset ?? a['data-srcset'];
		for (const u of [a['data-old-hires'], a['data-src'], a['data-a-hires'], set?.split(',').map((x) => x.trim().split(' ')[0]).pop(), a.src]) if (u && /^https?:/.test(u)) urls.push(decode(u));
	}
	const best = urls.find((u) => /\/images\/I\//.test(u)) ?? urls.find((u) => !/\/images\/G\/|sprite|transparent|pixel/i.test(u));
	return best ? best.replace(/\._[^/]*_\./, '.') : null;
}

/**
 * Gift lists and registries don't use the classic wish list rows: read any product tiles
 * instead, one per product (ASIN), from their links, pictures and prices.
 */
function parseProductTiles(html: string, base: URL): ImportHint[] {
	const byAsin = new Map<string, ImportHint>();
	for (const m of html.matchAll(/<a\b[^>]*href=["']([^"']*\/(?:dp|gp\/product)\/([A-Z0-9]{10})[^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
		const asin = m[2].toUpperCase();
		const attrs = parseAttrs(m[0].slice(0, m[0].indexOf('>') + 1));
		const inner = m[3];
		const alt = inner.match(/<img\b[^>]*\balt=["']([^"']+)["']/i)?.[1];
		const img = photoIn(inner);
		const name = [decode(attrs.title ?? ''), decode(attrs['aria-label'] ?? ''), text(inner), decode(alt ?? '')].map((t) => t.trim()).sort((a, b) => b.length - a.length)[0];
		const hint = byAsin.get(asin) ?? { url: `https://${base.hostname}/dp/${asin}`, title: null, image_url: null, price: null, currency: amazonCurrency(base.hostname) };
		if (name && name.length > (hint.title?.length ?? 0) && name.length < 300) hint.title = name;
		if (img && !hint.image_url) hint.image_url = img;
		// A price shown just after the product link belongs to it.
		if (hint.price == null) {
			const after = html.slice(m.index! + m[0].length, m.index! + m[0].length + 3000);
			const price = after.match(/class=["']a-offscreen["'][^>]*>([^<]*\d[^<]*)</i);
			if (price && !/\/dp\/[A-Z0-9]{10}/.test(after.slice(0, after.indexOf(price[0])))) hint.price = text(price[1]);
		}
		byAsin.set(asin, hint);
	}
	return [...byAsin.values()].filter((h) => h.title && !/^(see|shop|buy|add to|view|more)\b/i.test(h.title));
}

/**
 * An Amazon registry's gift grid (wedding, baby and other registries). Amazon's registry page
 * doesn't carry the gifts; it loads them afterwards from this grid, where each gift is a tile
 * ("faceout") with its name, photo, link, price and how many are wanted and bought. Gifts that
 * are already all bought are left out.
 */
export function parseAmazonRegistry(html: string, base: URL): ImportHint[] {
	const out: ImportHint[] = [];
	const seen = new Set<string>();
	const starts = [...html.matchAll(/<div\b[^>]*class=["'][^"']*\bgr-single-faceout\b[^"']*["'][^>]*>/gi)];
	starts.forEach((m, i) => {
		const tile = html.slice(m.index!, starts[i + 1]?.index ?? Math.min(html.length, m.index! + 40000));
		const attr = (name: string) => {
			const q = tile.match(new RegExp(`${name}=(?:"([^"]*)"|'([^']*)')`, 'i'));
			return q ? (q[1] ?? q[2]) : undefined;
		};
		const pick = attr('data-faceout-select');
		let info: { itemid?: string; producttitle?: string } = {};
		try {
			info = pick ? JSON.parse(decode(pick)) : {};
		} catch {
			info = {};
		}
		const asin = info.itemid?.match(/ASIN:([A-Z0-9]{10})/i)?.[1]?.toUpperCase() ?? tile.match(/\/dp\/([A-Z0-9]{10})/)?.[1];
		if (!asin || seen.has(asin)) return;
		const bought = tile.match(/gr-faceout-purchased-quantity["'][^>]*>\s*(\d+)\s*<\/span>\s*of\s*(\d+)/i);
		if (bought && Number(bought[1]) >= Number(bought[2])) return;
		const named = tile.match(/<h2\b[^>]*aria-label=(?:"([^"]*)"|'([^']*)')/i)?.slice(1).find(Boolean);
		const title = decode(info.producttitle ?? named ?? '').trim();
		if (!title) return;
		seen.add(asin);
		// The tile's own price comes first; "List:" prices and loading placeholders aren't it.
		const price = [...tile.matchAll(/class=["']a-offscreen["'][^>]*>([^<]*)</gi)].map((x) => text(x[1])).find((x) => /^[^\d]{0,4}\d[\d.,]*$/.test(x));
		out.push({ url: `https://${base.hostname}/dp/${asin}`, title, image_url: photoIn(tile), price: price ?? null, currency: amazonCurrency(base.hostname) });
	});
	return out;
}

/** Where an Amazon registry page's gift grid is, read from the page (its id and kind). */
export function registryGridUrl(html: string, page: URL): URL | null {
	const id = html.match(/"guestRegistryId"\s*:\s*"([A-Z0-9]{6,20})"/i)?.[1] ?? page.pathname.match(/\/guest-view\/([A-Z0-9]{6,20})(?:[/?#]|$)/i)?.[1];
	const kind = html.match(/"eventType"\s*:\s*"([a-z_-]{2,30})"/i)?.[1] ?? (/\/wedding\//i.test(page.pathname) ? 'wedding' : null);
	if (!id || !kind) return null;
	const grid = new URL(`/registries/gl/widget/product-grid-container/${id}`, `https://${page.hostname}`);
	grid.search = new URLSearchParams({ eventType: kind, ctaType: 'Purchase', sort: 'priority', sortDirection: 'desc' }).toString();
	return grid;
}

export interface WishlistImport {
	items: ImportHint[];
	blocked: boolean;
	/** What Amazon sent instead, when no items were found (for the error message). */
	saw?: string;
}

/** Fetch a public Amazon wish list and read its items. */
/**
 * Where the next page of a wish list is. Amazon sends a list in pages of about ten (the page you
 * see loads more as you scroll), and says where the next one is in one of a few ways: a hidden
 * "showMoreUrl", a "See more" link, or a "lastEvaluatedKey". The end has an endOfListMarker.
 */
export function nextWishlistPage(html: string, base: URL): URL | null {
	if (/id=["']endOfListMarker["']/i.test(html)) return null;
	const decode = (v: string) => v.replace(/&amp;/g, '&').replace(/&#x2F;|&#47;/gi, '/').trim();
	const inputValue = (name: string) => {
		for (const tag of html.match(/<input\b[^>]*>/gi) ?? []) {
			if (!new RegExp(`name=["']${name}["']`, 'i').test(tag)) continue;
			const v = tag.match(/value=["']([^"']*)["']/i)?.[1];
			if (v) return decode(v);
		}
		return null;
	};
	const tryUrl = (v: string | null) => {
		if (!v) return null;
		try {
			const u = new URL(v, base);
			return isAmazon(u) ? u : null;
		} catch {
			return null;
		}
	};
	const more = tryUrl(inputValue('showMoreUrl'));
	if (more) return more;
	for (const tag of html.match(/<a\b[^>]*>/gi) ?? []) {
		if (!/wl-see-more/i.test(tag)) continue;
		const href = tryUrl(decode(tag.match(/href=["']([^"']+)["']/i)?.[1] ?? ''));
		if (href) return href;
	}
	const lek = inputValue('lastEvaluatedKey');
	if (lek) {
		const u = new URL(base.toString());
		u.searchParams.set('lek', lek);
		u.searchParams.set('type', 'wishlist');
		u.searchParams.set('ajax', 'true');
		return u;
	}
	return null;
}

const WISHLIST_MAX_PAGES = 30;
const WISHLIST_MAX_ITEMS = 600;

export async function importAmazonWishlist(input: string, fetcher: typeof fetch = fetch): Promise<WishlistImport> {
	const url = normaliseUrl(input);
	if (!url) return { items: [], blocked: false };
	// "owner-view" is the owner's own (signed-in) page; the public one is "guest-view".
	url.pathname = url.pathname.replace('/registries/gl/owner-view/', '/registries/gl/guest-view/');
	try {
		const res = await fetcher(url.toString(), { headers: BROWSER_HEADERS, redirect: 'follow', signal: AbortSignal.timeout(TIMEOUT_MS) });
		const html = await readCapped(res);
		const base = new URL(res.url || url.toString());
		// A registry: its page has no gifts in it (only the odd ad), they come from its gift grid.
		const grid = registryGridUrl(html, base);
		if (grid) {
			try {
				const r = await fetcher(grid.toString(), {
					headers: { ...BROWSER_HEADERS, referer: base.toString(), 'x-requested-with': 'XMLHttpRequest' },
					redirect: 'follow',
					signal: AbortSignal.timeout(TIMEOUT_MS)
				});
				const gifts = r.ok ? parseAmazonRegistry(await readCapped(r), base) : [];
				if (gifts.length) return { items: gifts.slice(0, WISHLIST_MAX_ITEMS), blocked: false };
			} catch {
				/* read the page itself, below */
			}
		}
		const items = parseAmazonWishlist(html, base);
		if (items.length) {
			// The rest of the list, page by page, until Amazon says that's the end.
			const seen = new Set(items.map((i) => i.url));
			const started = Date.now();
			let next = nextWishlistPage(html, base);
			for (let page = 1; next && page < WISHLIST_MAX_PAGES && items.length < WISHLIST_MAX_ITEMS && Date.now() - started < 20_000; page++) {
				let more: string;
				try {
					const r = await fetcher(next.toString(), {
						headers: { ...BROWSER_HEADERS, referer: base.toString(), 'x-requested-with': 'XMLHttpRequest' },
						redirect: 'follow',
						signal: AbortSignal.timeout(TIMEOUT_MS)
					});
					if (!r.ok) break;
					more = await readCapped(r);
				} catch {
					break;
				}
				const fresh = parseAmazonWishlist(more, base).filter((i) => !seen.has(i.url));
				if (!fresh.length) break;
				for (const i of fresh) {
					seen.add(i.url);
					items.push(i);
				}
				next = nextWishlistPage(more, base);
			}
			return { items: items.slice(0, WISHLIST_MAX_ITEMS), blocked: false };
		}
		const pageTitle = text(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '').slice(0, 80);
		const blocked = res.status >= 400 || /validateCaptcha|Enter the characters you see below|Sorry! Something went wrong|automated access/i.test(html);
		const signIn = /ap\/signin|Amazon Sign-In/i.test(res.url + pageTitle);
		return { items: [], blocked: blocked || signIn, saw: signIn ? 'its sign-in page' : pageTitle ? `a page titled “${pageTitle}” (${res.status})` : `an empty page (${res.status})` };
	} catch {
		return { items: [], blocked: true, saw: 'nothing (it didn’t answer in time)' };
	}
}

/* ------------------------------------------------------------ Elfster wish lists */

/**
 * An Elfster wish list link: elfster.com/w/<profile>/<list> (what Elfster's share button gives),
 * or /profile/<user>/wish-lists/<list id>.
 */
export function elfsterList(url: URL): { profile: string; slug: string } | { id: string } | null {
	if (!/(^|\.)elfster\.com$/i.test(url.hostname)) return null;
	const w = url.pathname.match(/^\/w\/([^/]+)\/([^/]+)/i);
	if (w) return { profile: decodeURIComponent(w[1]), slug: decodeURIComponent(w[2]) };
	const p = url.pathname.match(/^\/profile\/[^/]+\/wish-lists\/([0-9a-f-]{36})/i);
	return p ? { id: p[1] } : null;
}
export const isElfsterList = (url: URL) => elfsterList(url) !== null;

type ElfsterWish = {
	title?: string;
	sourceUrl?: string | null;
	url?: string | null;
	imageUrl?: string | null;
	imageUrlIsDefault?: boolean;
	price?: { amount?: number | null; currency?: string | null } | null;
	sortPriority?: number;
};

/** Elfster's wishes as gifts: the shop's own link (not Elfster's click tracker), photo, price. */
export function parseElfsterWishes(wishes: unknown): ImportHint[] {
	if (!Array.isArray(wishes)) return [];
	const unwrap = (link: string | null | undefined) => {
		try {
			return link ? new URL(link).searchParams.get('url') : null;
		} catch {
			return null;
		}
	};
	return (wishes as ElfsterWish[])
		.filter((w) => w && typeof w.title === 'string' && w.title.trim())
		.sort((a, b) => (a.sortPriority ?? 0) - (b.sortPriority ?? 0))
		.map((w) => ({
			url: w.sourceUrl || unwrap(w.url) || undefined,
			title: w.title!.trim(),
			image_url: w.imageUrl && !w.imageUrlIsDefault ? w.imageUrl : null,
			price: typeof w.price?.amount === 'number' ? w.price.amount : null,
			currency: w.price?.currency ?? null
		}));
}

/**
 * Read the gifts off a public Elfster wish list. Elfster's site draws lists in the browser from
 * its own public data (the list, then its wishes), so that's what's read here.
 */
export async function importElfsterList(input: string, fetcher: typeof fetch = fetch): Promise<WishlistImport> {
	const url = normaliseUrl(input);
	const ref = url ? elfsterList(url) : null;
	if (!ref) return { items: [], blocked: false };
	const api = (path: string) => fetcher(`https://www.elfster.com${path}`, { headers: { ...BROWSER_HEADERS, accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
	try {
		let id: string;
		if ('id' in ref) id = ref.id;
		else {
			const res = await api(`/v1/u/${encodeURIComponent(ref.profile)}/w/${encodeURIComponent(ref.slug)}`);
			if (!res.ok) return { items: [], blocked: res.status === 401 || res.status === 403, saw: `HTTP ${res.status}` };
			const list = (await res.json()) as { wishlistId?: string };
			if (!list.wishlistId) return { items: [], blocked: false, saw: 'no list' };
			id = list.wishlistId;
		}
		const res = await api(`/v1/wishlists/${encodeURIComponent(id)}/wishes?limit=500`);
		if (!res.ok) return { items: [], blocked: res.status === 401 || res.status === 403, saw: `HTTP ${res.status}` };
		return { items: parseElfsterWishes(await res.json()), blocked: false };
	} catch {
		return { items: [], blocked: false, saw: 'no answer' };
	}
}

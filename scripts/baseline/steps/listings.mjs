// Step "listings": ordered post cards for every home section, archive page, tag page and author page,
// from the rendered DOM (falls back to raw HTML). Also tests how "Load more" behaves in a browser.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as cheerio from "cheerio";
import { BASE, SITE, FORCE, log, readJson, writeJson, renderedHtmlPath, normWs } from "../lib/common.mjs";
import { regions, cardsIn, parseCard } from "./extract.mjs";
import { rawHtml } from "./inventory.mjs";
import { launch, newContext, dismissPopups } from "../lib/browser.mjs";

function load(path) {
	const r = renderedHtmlPath(path);
	if (existsSync(r)) return { $: cheerio.load(readFileSync(r, "utf8")), source: "rendered" };
	const h = rawHtml(path);
	return h ? { $: cheerio.load(h), source: "raw" } : null;
}
const slugs = (cards) => cards.map((c) => c.slug);
const loadMore = ($, main) =>
	$(main)
		.find("a, button")
		.filter((_, a) => /load more/i.test($(a).text()))
		.map((_, a) => ({ tag: a.tagName, text: normWs($(a).text()), href: $(a).attr("href") ?? null }))
		.get()[0] ?? null;

function homeListing() {
	const L = load("/");
	const { $ } = L;
	const { main } = regions($);
	const sections = [];
	$(main)
		.find("section")
		.each((i, s) => {
			const cardEls = $(s).find('a[href*="/p/"][aria-label]').toArray();
			const heading = $(s)
				.find("h1, h2, h3")
				.filter((_, h) => $(h).closest('a[href*="/p/"]').length === 0)
				.first();
			const explore = $(s)
				.find("a")
				.filter((_, a) => /explore all/i.test($(a).text()))
				.map((_, a) => ({ text: normWs($(a).text()), href: $(a).attr("href") }))
				.get();
			const tagLinks = $(s)
				.find('a[href*="/t/"]')
				.filter((_, a) => $(a).closest('a[href*="/p/"]').length === 0 && !/explore all/i.test($(a).text()))
				.map((_, a) => ({ label: normWs($(a).text()), href: $(a).attr("href") }))
				.get();
			const buttons = $(s).find("button").map((_, b) => normWs($(b).text())).get().filter(Boolean);
			const imgs = $(s).find("img").filter((_, im) => $(im).closest('a[href*="/p/"]').length === 0).map((_, im) => ({ src: $(im).attr("src"), alt: $(im).attr("alt") ?? null })).get();
			const bg = $(s).find("picture img, [class*='bg-cover']").first();
			sections.push({
				index: i,
				heading: heading.length ? normWs(heading.text()) : null,
				heading_tag: heading.length ? heading[0].tagName : null,
				text: cardEls.length ? null : normWs($(s).text()).slice(0, 500),
				explore_all: explore,
				cards: cardEls.map((a) => parseCard($, a)),
				slugs: cardEls.map((a) => parseCard($, a).slug),
				tag_links: tagLinks,
				buttons,
				images: imgs,
			});
		});
	return { path: "/", source: L.source, sections };
}

function listingPages(basePath, urls) {
	const pages = urls
		.filter((u) => u.path === basePath || u.path.startsWith(basePath + "?page="))
		.filter((u) => u.status === 200 && !u.redirects.length)
		.map((u) => ({ u, n: Number(new URL(u.path, SITE).searchParams.get("page") || 1) }))
		.sort((a, b) => a.n - b.n);
	const out = [];
	let prev = null;
	for (const { u, n } of pages) {
		const L = load(u.path);
		if (!L) continue;
		const { $ } = L;
		const { main } = regions($);
		const cards = cardsIn($, main);
		const sig = slugs(cards).join(" ");
		const echo = prev !== null && sig === prev;
		prev = sig;
		out.push({
			path: u.path,
			page: n,
			source: L.source,
			echo_of_previous_page: echo,
			heading: normWs($(main).find("h1").first().text()) || null,
			cards: echo ? [] : cards,
			slugs: echo ? [] : slugs(cards),
			load_more: loadMore($, main),
		});
	}
	return out;
}

function profile($) {
	const { main } = regions($);
	const firstCard = $(main).find('a[href*="/p/"][aria-label]').first();
	// Everything in main before the first card is the profile block.
	const imgs = $(main).find("img").filter((_, i) => $(i).closest('a[href*="/p/"]').length === 0);
	const social = $(main)
		.find("a[href]")
		.filter((_, a) => $(a).closest('a[href*="/p/"]').length === 0 && !/^\/p\//.test($(a).attr("href")) && !/load more/i.test($(a).text()))
		.map((_, a) => ({ href: $(a).attr("href"), text: normWs($(a).text()) || null }))
		.get();
	const texts = $(main)
		.find("h1, h2, h3, p")
		.filter((_, e) => $(e).closest('a[href*="/p/"]').length === 0)
		.map((_, e) => ({ tag: e.tagName, text: normWs($(e).text()) }))
		.get()
		.filter((t) => t.text);
	return { name: texts.find((t) => /^h[1-3]$/.test(t.tag))?.text ?? null, texts, avatar: imgs.first().attr("src") ?? null, links: social, has_cards: firstCard.length > 0 };
}

async function loadMoreMechanics() {
	// Open /archive in a browser, click "Load more", and record what happens (navigation vs XHR append).
	const { browser, ua } = await launch();
	const ctx = await newContext(browser, ua, { width: 1440 });
	const page = await ctx.newPage();
	const reqs = [];
	page.on("request", (r) => {
		const u = new URL(r.url());
		if (u.host === "labs.lamatic.ai" && ["xhr", "fetch", "document"].includes(r.resourceType())) reqs.push({ type: r.resourceType(), method: r.method(), url: u.pathname + u.search });
	});
	await page.goto(SITE + "/archive", { waitUntil: "load", timeout: 60000 });
	await dismissPopups(page);
	const before = await page.$$eval('a[href*="/p/"][aria-label]', (as) => as.length);
	const lm = page.locator("a, button").filter({ hasText: /load more/i }).first();
	const lmInfo = await lm.evaluate((el) => ({ tag: el.tagName.toLowerCase(), href: el.getAttribute("href") })).catch(() => null);
	reqs.length = 0;
	const urlBefore = page.url();
	await lm.click().catch(() => {});
	await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {});
	await page.waitForTimeout(1500);
	const after = await page.$$eval('a[href*="/p/"][aria-label]', (as) => as.length);
	const urlAfter = page.url();
	// Filter chips: click the first chip and see whether the URL or the cards change.
	await page.goto(SITE + "/archive", { waitUntil: "load", timeout: 60000 });
	await dismissPopups(page);
	const chipReqs = [];
	page.on("request", (r) => {
		const u = new URL(r.url());
		if (u.host === "labs.lamatic.ai" && ["xhr", "fetch", "document"].includes(r.resourceType())) chipReqs.push({ type: r.resourceType(), method: r.method(), url: u.pathname + u.search });
	});
	const chip = page.locator("main button, button").filter({ hasText: /^How-to$/ }).first();
	const chipBefore = page.url();
	await chip.click().catch(() => {});
	await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {});
	await page.waitForTimeout(1500);
	const chipAfter = page.url();
	const chipCards = await page.$$eval('a[href*="/p/"][aria-label]', (as) => as.map((a) => a.getAttribute("href")));
	await browser.close();
	return {
		load_more: {
			element: lmInfo,
			url_before: urlBefore,
			url_after: urlAfter,
			cards_before: before,
			cards_after: after,
			site_requests_on_click: reqs,
			summary:
				lmInfo?.tag === "a"
					? `"Load more" is an <a href="${lmInfo.href}"> link. Clicking it ${urlAfter !== urlBefore ? `navigates to ${new URL(urlAfter).pathname + new URL(urlAfter).search}` : "keeps the URL"}; cards on screen go ${before} → ${after}${after > before ? " (appended client-side)" : ""}.`
					: "Load more is not a link; see site_requests_on_click.",
		},
		filter_chip_how_to: { url_before: chipBefore, url_after: chipAfter, cards_after: chipCards.length, first_slugs: chipCards.slice(0, 9), site_requests_on_click: chipReqs },
	};
}

export async function run() {
	const out = join(BASE, "listings.json");
	if (!FORCE && existsSync(out)) return log("listings: cached");
	const urls = readJson(join(BASE, "urls.json")).urls;
	const home = homeListing();

	const archivePages = listingPages("/archive", urls);
	const A = load("/archive");
	const chips = A.$("button").map((_, b) => normWs(A.$(b).text())).get().filter((t) => t && !/^(subscribe|load more)$/i.test(t));
	const archiveIntro = regions(A.$).main.map((m) => A.$(m).find("h1").first().parent().text()).find(Boolean);

	const tagBases = [...new Set(urls.filter((u) => u.kind === "tag").map((u) => new URL(u.path, SITE).pathname))].sort();
	const tags = {};
	for (const t of tagBases) {
		const pages = listingPages(t, urls);
		if (!pages.length) continue;
		const L = load(t);
		const { main } = regions(L.$);
		tags[t.replace("/t/", "")] = {
			path: t,
			heading: normWs(L.$(main).find("h1").first().text()) || null,
			description: normWs(L.$(main).find("h1").first().nextAll("p").first().text()) || null,
			total_cards: pages.reduce((n, p) => n + p.cards.length, 0),
			pages,
		};
	}
	const authorBases = [...new Set(urls.filter((u) => u.kind === "author").map((u) => new URL(u.path, SITE).pathname))].sort();
	const authors = {};
	for (const a of authorBases) {
		const pages = listingPages(a, urls);
		if (!pages.length) continue;
		authors[a.replace("/authors/", "")] = { path: a, profile: profile(load(a).$), total_cards: pages.reduce((n, p) => n + p.cards.length, 0), pages };
	}
	const authorsIndex = load("/authors");
	const authorsIndexLinks = authorsIndex
		? authorsIndex.$('a[href*="/authors/"]').map((_, a) => ({ href: authorsIndex.$(a).attr("href"), text: normWs(authorsIndex.$(a).text()) })).get()
		: [];
	const tagsIndex = load("/tags");
	const tagsIndexLinks = tagsIndex ? tagsIndex.$('a[href*="/t/"]').map((_, a) => ({ href: tagsIndex.$(a).attr("href"), text: normWs(tagsIndex.$(a).text()) })).get() : [];

	const mechanics = await loadMoreMechanics();
	writeJson(out, {
		captured_at: new Date().toISOString(),
		card_fields: "tag (+ tag_more like '+1'), title, subtitle, authors_text ('Name, +N'), author_avatars[{name,src}], date_text ('Mon D, YYYY'), read_time_text ('N min read'), cover_image",
		home,
		archive: { intro_text: archiveIntro ? normWs(archiveIntro) : null, filter_chips: chips, pages: archivePages, total_cards: archivePages.reduce((n, p) => n + p.cards.length, 0) },
		load_more_mechanics: mechanics,
		tags,
		authors,
		authors_index: { path: "/authors", links: authorsIndexLinks },
		tags_index: { path: "/tags", links: tagsIndexLinks },
	});
	log(`listings: home ${home.sections.length} sections, archive ${archivePages.length} pages, ${Object.keys(tags).length} tags, ${Object.keys(authors).length} authors`);
}

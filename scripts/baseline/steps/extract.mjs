// Step "extract": one JSON record per 200 URL (plus the 404 probe) at pages/<kind>/<name>.json.
// Static fields (head, JSON-LD, content, images, links, tables, embeds, counts) come from the raw
// HTTP response, which is what crawlers index. Client-rendered fields (Keep Reading, card read times)
// come from the Playwright-rendered DOM when it exists.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as cheerio from "cheerio";
import { BASE, SITE, FORCE, log, readJson, writeJson, recordPath, renderedHtmlPath, normWs, sha256, safeName, RAW } from "../lib/common.mjs";
import { imageInfo, saveIndex } from "../lib/phash.mjs";
import { rawHtml, PROBE_404 } from "./inventory.mjs";

export const DATE_RE = /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2}, \d{4}$/;
export const READ_RE = /^\d+ min read$/;

// ---------------------------------------------------------------- regions
export function regions($) {
	const bodyKids = $("body").children().toArray();
	const header = bodyKids.filter((el) => $(el).children("nav").length > 0);
	const footer = bodyKids.filter((el) => $(el).hasClass("footer"));
	const main = bodyKids.filter((el) => !header.includes(el) && !footer.includes(el) && !["script", "style", "noscript", "link"].includes(el.tagName));
	return { header, footer, main };
}

// ---------------------------------------------------------------- head
export function extractHead($) {
	const meta = (sel) => $(sel).attr("content") ?? null;
	const og = {};
	const tw = {};
	const article = {};
	$("meta[property], meta[name]").each((_, m) => {
		const k = $(m).attr("property") || $(m).attr("name");
		const v = $(m).attr("content") ?? null;
		const put = (obj, key) => {
			if (obj[key] === undefined) obj[key] = v;
			else obj[key] = [].concat(obj[key], v);
		};
		if (k.startsWith("og:")) put(og, k);
		else if (k.startsWith("twitter:")) put(tw, k);
		else if (k.startsWith("article:")) put(article, k);
	});
	return {
		title: normWs($("head title").first().text()) || null,
		meta_description: meta('meta[name="description"]'),
		canonical: $('link[rel="canonical"]').attr("href") ?? null,
		robots: meta('meta[name="robots"]'),
		keywords: meta('meta[name="keywords"]'),
		author: meta('meta[name="author"]'),
		fb_app_id: meta('meta[name="fb:app_id"], meta[property="fb:app_id"]'),
		theme_color: meta('meta[name="theme-color"]'),
		viewport: meta('meta[name="viewport"]'),
		referrer: meta('meta[name="referrer"]'),
		og,
		twitter: tw,
		article,
		icons: $('link[rel~="icon"], link[rel="apple-touch-icon"], link[rel="apple-touch-startup-image"], link[rel="mask-icon"], link[rel="manifest"]')
			.map((_, l) => ({ rel: $(l).attr("rel"), href: $(l).attr("href"), sizes: $(l).attr("sizes") ?? null, type: $(l).attr("type") ?? null }))
			.get(),
		rss: $('link[rel="alternate"][type*="rss"], link[rel="alternate"][type*="atom"]')
			.map((_, l) => ({ title: $(l).attr("title") ?? null, href: $(l).attr("href"), type: $(l).attr("type") }))
			.get(),
		hreflang: $('link[rel="alternate"][hreflang]').map((_, l) => ({ hreflang: $(l).attr("hreflang"), href: $(l).attr("href") })).get(),
	};
}

export function extractJsonLd($) {
	return $('script[type="application/ld+json"]')
		.map((_, s) => {
			const t = $(s).text();
			try {
				return JSON.parse(t);
			} catch {
				return { _unparseable: t.slice(0, 2000) };
			}
		})
		.get();
}

// ---------------------------------------------------------------- content
function textOf($, el) {
	const c = $(el).clone();
	c.find("script, style, noscript, svg, template, button, input, form").remove();
	// Block boundaries become spaces so words from adjacent blocks don't merge.
	c.find("p, div, li, h1, h2, h3, h4, h5, h6, td, th, tr, br, figcaption, small, blockquote").each((_, e) => {
		$(e).append(" ");
	});
	return normWs(c.text());
}

function headingOutline($, root) {
	return $(root)
		.find("h1, h2, h3, h4, h5, h6")
		.map((_, h) => ({ level: Number(h.tagName[1]), text: normWs($(h).text()), id: $(h).attr("id") ?? $(h).parent().attr("id") ?? null }))
		.get();
}

function captionFor($, img) {
	const block = $(img).closest(".dream-post-content-imageBlock, figure, [class*='imageBlock']");
	const scope = block.length ? block : $(img).parent().parent();
	const cap = scope.find(".dream-post-content-figcaption, figcaption").first();
	return cap.length ? normWs(cap.text()) : null;
}

function images($, root, region) {
	return $(root)
		.find("img")
		.map((_, i) => ({
			region,
			src: $(i).attr("src") ?? null,
			alt: $(i).attr("alt") ?? null,
			caption: captionFor($, i),
			width: $(i).attr("width") ? Number($(i).attr("width")) : null,
			height: $(i).attr("height") ? Number($(i).attr("height")) : null,
			loading: $(i).attr("loading") ?? null,
			link: $(i).closest("a").attr("href") ?? null,
		}))
		.get()
		.filter((x) => x.src);
}

function links($, root, region) {
	return $(root)
		.find("a[href]")
		.map((_, a) => ({
			region,
			href: $(a).attr("href"),
			text: normWs($(a).text()) || null,
			aria_label: $(a).attr("aria-label") ?? null,
			rel: $(a).attr("rel") ?? null,
			target: $(a).attr("target") ?? null,
		}))
		.get();
}

function tables($, root) {
	return $(root)
		.find("table")
		.map((_, t) => [
			$(t)
				.find("tr")
				.map((_, tr) => [$(tr).find("th, td").map((_, c) => normWs($(c).text())).get()])
				.get(),
		])
		.get();
}

const YT_RE = /(?:youtube(?:-nocookie)?\.com\/(?:watch\?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/;
function embeds($, root) {
	const out = [];
	const seen = new Set();
	const push = (e) => {
		const k = e.type + ":" + (e.id || e.src);
		if (seen.has(k)) return;
		seen.add(k);
		out.push(e);
	};
	$(root)
		.find("iframe, video, audio, noscript, [data-embed], blockquote.twitter-tweet, blockquote.instagram-media")
		.each((_, el) => {
			const html = $.html(el);
			const yt = html.match(YT_RE);
			if (yt) return push({ type: "youtube", id: yt[1], src: `https://www.youtube.com/watch?v=${yt[1]}` });
			if (el.tagName === "iframe") return push({ type: "iframe", src: $(el).attr("src") ?? $(el).attr("data-src") ?? null });
			if (el.tagName === "video" || el.tagName === "audio") return push({ type: el.tagName, src: $(el).attr("src") ?? $(el).find("source").attr("src") ?? null });
			if (/twitter-tweet|x\.com\/\w+\/status/.test(html)) return push({ type: "tweet", src: (html.match(/https:\/\/(?:twitter|x)\.com\/[^"'\s<]+/) || [null])[0] });
		});
	$(root)
		.find(".dream-post-content-htmlSnippet")
		.each((_, el) => push({ type: "html_snippet", src: null, html_sha256: sha256($.html(el)) }));
	return out;
}

function counts($, root, { imgs, tbls, embs }) {
	const quotes = $(root).find("blockquote").length;
	const pull = $(root).find(".dream-post-content-quote").length;
	return {
		images: imgs.length,
		tables: tbls.length,
		table_cells: tbls.reduce((n, t) => n + t.reduce((m, r) => m + r.length, 0), 0),
		list_items: $(root).find("li").length,
		ordered_lists: $(root).find("ol").length,
		unordered_lists: $(root).find("ul").length,
		blockquotes: quotes,
		pull_quotes: pull,
		quotes_total: quotes + pull,
		embeds: embs.length,
		code_blocks: $(root).find("pre").length,
		headings: $(root).find("h1,h2,h3,h4,h5,h6").length,
		paragraphs: $(root).find("p").length,
		links: $(root).find("a[href]").length,
	};
}

// ---------------------------------------------------------------- cards (listings, keep reading)
export function parseCard($, a) {
	const el = $(a);
	const tagSpan = el.find('span[tabindex="0"]').first();
	const tagText = tagSpan.length ? normWs(tagSpan.text()) : null;
	const tagMatch = tagText ? tagText.match(/^(.*?)(\+\d+)?$/) : null;
	const ps = el.find("p").map((_, p) => normWs($(p).text())).get();
	const h3 = el.find("h3").first();
	const subtitleEl = h3.nextAll("p").first();
	const cover = el.find("picture img").first();
	const avatars = el
		.find("img")
		.filter((_, i) => $(i).closest("picture").length === 0)
		.map((_, i) => ({ name: $(i).attr("alt") ?? null, src: $(i).attr("src") ?? null }))
		.get();
	const authorText = el
		.find("span")
		.filter((_, s) => $(s).children().length === 0 && /, \+\d+$|^[^•]+$/.test(normWs($(s).text())))
		.map((_, s) => normWs($(s).text()))
		.get()
		.find((t) => avatars.some((av) => av.name && t.startsWith(av.name)));
	return {
		href: el.attr("href"),
		slug: (el.attr("href") || "").replace(/^.*\/p\//, "").replace(/[?#].*$/, ""),
		aria_label: el.attr("aria-label") ?? null,
		tag: tagMatch ? normWs(tagMatch[1]) || null : null,
		tag_more: tagMatch && tagMatch[2] ? tagMatch[2] : null,
		title: h3.length ? normWs(h3.text()) : null,
		subtitle: subtitleEl.length ? normWs(subtitleEl.text()) : null,
		authors_text: authorText ?? null,
		author_avatars: avatars,
		date_text: ps.find((t) => DATE_RE.test(t)) ?? null,
		read_time_text: ps.find((t) => READ_RE.test(t)) ?? null,
		cover_image: cover.length ? { src: cover.attr("src"), alt: cover.attr("alt") ?? null } : null,
	};
}
export function cardsIn($, root) {
	return $(root)
		.find('a[href*="/p/"][aria-label]')
		.toArray()
		.map((a) => parseCard($, a));
}

// ---------------------------------------------------------------- posts
function postHeader($, content) {
	const header = content.prev();
	const crumbs = header
		.find("ul")
		.first()
		.find("li")
		.map((_, li) => ({ text: normWs($(li).text()), href: $(li).find("a").attr("href") ?? null }))
		.get();
	const h1 = header.find("h1").first();
	const subtitle = h1.nextAll("p").first();
	const authorLinks = header.find('a[href*="/authors/"]');
	const avatars = header
		.find("img")
		.filter((_, i) => $(i).closest("picture").length === 0)
		.map((_, i) => ({ name: $(i).attr("alt") ?? null, src: $(i).attr("src") ?? null }))
		.get();
	const authors = authorLinks
		.map((_, a) => {
			const name = normWs($(a).text());
			return { name, href: $(a).attr("href"), avatar: avatars.find((v) => v.name === name)?.src ?? null };
		})
		.get();
	for (const av of avatars) if (!authors.some((a) => a.name === av.name)) authors.push({ name: av.name, href: null, avatar: av.src });
	const ps = header.find("p").map((_, p) => normWs($(p).text())).get();
	const hero = header.find("picture img").first();
	return {
		breadcrumbs: crumbs,
		title: normWs(h1.text()) || null,
		subtitle: subtitle.length ? normWs(subtitle.text()) : null,
		authors,
		date_text: ps.find((t) => DATE_RE.test(t)) ?? null,
		read_time_text: ps.find((t) => READ_RE.test(t)) ?? null,
		tags: header
			.find('a[href^="/t/"], a[href*="labs.lamatic.ai/t/"]')
			.map((_, a) => ({ label: normWs($(a).text()), href: $(a).attr("href") }))
			.get(),
		hero_image: hero.length ? { src: hero.attr("src"), alt: hero.attr("alt") ?? null } : null,
	};
}

function keepReading($) {
	const h = $("h3").filter((_, x) => normWs($(x).text()) === "Keep Reading").first();
	if (!h.length) return null;
	const box = h.parent();
	return {
		heading: "Keep Reading",
		cards: cardsIn($, box),
		slugs: box
			.find('a[href^="/p/"], a[href*="labs.lamatic.ai/p/"]')
			.map((_, a) => $(a).attr("href").replace(/^.*\/p\//, ""))
			.get()
			.filter((v, i, arr) => arr.indexOf(v) === i),
		view_more: box.find("a").filter((_, a) => /view more/i.test($(a).text())).map((_, a) => ({ text: normWs($(a).text()), href: $(a).attr("href") })).get()[0] ?? null,
	};
}

// ---------------------------------------------------------------- record
export async function buildRecord(entry) {
	const html = rawHtml(entry.path);
	if (!html) return null;
	const $ = cheerio.load(html);
	const { header, footer, main } = regions($);
	const isPost = entry.kind === "post";
	const content = $("#content-blocks").first();
	const mainRoot = isPost && content.length ? content : main;
	const mainImgs = images($, mainRoot, "main");
	const heroImgs = isPost && content.length ? images($, content.prev(), "post_header") : [];
	const allImgs = [...heroImgs, ...mainImgs];
	const tbls = tables($, mainRoot);
	const embs = embeds($, mainRoot);
	const text = textOf($, mainRoot);
	const head = extractHead($);

	// Perceptual hashes (deduped per image URL by the cache).
	for (const img of allImgs) {
		const info = await imageInfo(img.src);
		img.dhash = info.dhash ?? null;
		img.natural_width = info.natural_width ?? null;
		img.natural_height = info.natural_height ?? null;
		if (info.error) img.hash_error = info.error;
	}
	for (const key of ["og:image", "twitter:image"]) {
		const src = key.startsWith("og") ? head.og[key] : head.twitter[key];
		if (typeof src === "string") {
			const info = await imageInfo(src);
			(head.image_hashes ??= {})[key] = { src, dhash: info.dhash ?? null, natural_width: info.natural_width ?? null, natural_height: info.natural_height ?? null };
		}
	}

	const rec = {
		path: entry.path,
		url: entry.url,
		kind: entry.kind,
		status: entry.status,
		redirects: entry.redirects,
		final_url: entry.final_url,
		twin: entry.twin,
		raw_html_sha256: sha256(html),
		head,
		json_ld: extractJsonLd($),
		main: {
			scope: isPost && content.length ? "#content-blocks (article body only)" : "body minus header nav and footer",
			text,
			text_sha256: sha256(text),
			word_count: text ? text.split(" ").length : 0,
		},
		headings: headingOutline($, mainRoot),
		images: allImgs,
		links: [...links($, isPost && content.length ? content.parent() : main, "main"), ...links($, header, "header"), ...links($, footer, "footer")],
		tables: tbls,
		embeds: embs,
		counts: counts($, mainRoot, { imgs: mainImgs, tbls, embs }),
	};

	const rpath = renderedHtmlPath(entry.path);
	const rendered = existsSync(rpath) ? cheerio.load(readFileSync(rpath, "utf8")) : null;
	rec.rendered = !!rendered;
	if (isPost) {
		const hdrSrc = rendered && rendered("#content-blocks").length ? rendered : $;
		rec.post = postHeader(hdrSrc, hdrSrc("#content-blocks").first());
		rec.post.keep_reading = rendered ? keepReading(rendered) : null;
		const rj = join(RAW, "rendered", safeName(entry.path) + ".render.json");
		if (existsSync(rj)) {
			const r = readJson(rj);
			rec.post.recommended_posts_api = r.recommended ? { url: r.recommended.url, status: r.recommended.status } : null;
			rec.popups_seen = r.popups;
		}
	} else if (rendered) {
		const R = regions(rendered);
		rec.cards = cardsIn(rendered, R.main);
		rec.rendered_headings = headingOutline(rendered, R.main);
	}
	return rec;
}

export async function run() {
	const urls = readJson(join(BASE, "urls.json")).urls;
	const targets = urls.filter((u) => (u.status === 200 && !u.redirects.length) || u.path === PROBE_404);
	let n = 0;
	let skipped = 0;
	for (const e of targets) {
		const out = recordPath(e.path, e.path === PROBE_404 ? "404" : e.kind);
		if (!FORCE && existsSync(out)) {
			skipped++;
			continue;
		}
		const rec = await buildRecord(e);
		if (rec) writeJson(out, rec);
		if (++n % 25 === 0) {
			saveIndex();
			log(`extract: ${n} records`);
		}
	}
	saveIndex();
	log(`extract: ${n} written, ${skipped} cached`);
}

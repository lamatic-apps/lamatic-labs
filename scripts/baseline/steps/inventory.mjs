// Step "inventory": build urls.json from the sitemap, a full crawl from "/", the 12-month analytics
// paths and the API's published posts. Every URL is fetched (GET, rate-limited), its redirect chain
// recorded, and its trailing-slash twin fetched too. Raw HTML goes to baseline/raw/http/.
import { existsSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import * as cheerio from "cheerio";
import {
	BASE, RAW, SITE, HOST, FORCE, log, writeJson, readJson, ensureDir, siteGet, normPath, kindOf, twinOf,
	baseOf, safeName, rawHtmlPath, isPrivateOrDisallowed, sha256, stats,
} from "../lib/common.mjs";

export const PROBE_404 = "/p/baseline-404-probe-does-not-exist";
const metaPath = (pathq) => join(RAW, "http", safeName(pathq) + ".meta.json");

/** Fetch with on-disk cache (resumable). Returns meta {status, chain, final_url, headers, sha256, fetched_at}. */
export async function fetchCached(pathq) {
	const mp = metaPath(pathq);
	if (!FORCE && existsSync(mp)) return readJson(mp);
	let r;
	try {
		r = await siteGet(SITE + pathq);
	} catch (e) {
		const meta = { path: pathq, status: null, error: String(e.message || e), chain: [], final_url: null, fetched_at: new Date().toISOString() };
		stats.errors.push({ path: pathq, error: meta.error });
		return meta; // not cached, so a re-run retries it
	}
	const meta = {
		path: pathq,
		status: r.status,
		chain: r.chain,
		final_url: r.final_url,
		offsite: !!r.offsite,
		error: r.error ?? null,
		headers: r.headers,
		body_sha256: r.body != null ? sha256(r.body) : null,
		fetched_at: new Date().toISOString(),
	};
	ensureDir(join(RAW, "http"));
	if (r.body != null && (r.headers["content-type"] || "").includes("html")) writeFileSync(rawHtmlPath(pathq), r.body);
	else if (r.body != null) writeFileSync(join(RAW, "http", safeName(pathq) + ".txt"), r.body);
	writeJson(mp, meta);
	return meta;
}
export function rawHtml(pathq) {
	const p = rawHtmlPath(pathq);
	return existsSync(p) ? readFileSync(p, "utf8") : null;
}

/** Internal crawlable links from a page. Keeps only ?page=N queries; drops fragments and other queries. */
export function crawlLinks(html, from) {
	const $ = cheerio.load(html);
	const out = new Set();
	$("a[href]").each((_, a) => {
		const href = $(a).attr("href");
		if (!href || href.startsWith("mailto:") || href.startsWith("javascript:")) return;
		let u;
		try {
			u = new URL(href, SITE + from);
		} catch {
			return;
		}
		if (u.host !== HOST) return; // includes labs.lamatic.ai:3002 (different port), handled as a defect
		const page = u.searchParams.get("page");
		u.search = page ? `?page=${page}` : "";
		u.hash = "";
		const p = u.pathname + u.search;
		if (isPrivateOrDisallowed(p)) return;
		out.add(p);
	});
	return [...out];
}

const CRAWL_KINDS = new Set(["home", "archive", "post", "tag", "author", "page"]);

export async function run() {
	const sources = new Map(); // base path -> Set(sources)
	const variantsSeen = new Map(); // base path -> Set(exact variant paths seen in sources)
	const add = (p, src) => {
		const exact = normPath(p);
		const b = baseOf(exact);
		if (!sources.has(b)) sources.set(b, new Set());
		sources.get(b).add(src);
		if (!variantsSeen.has(b)) variantsSeen.set(b, new Set());
		variantsSeen.get(b).add(exact);
		return b;
	};

	// 1. sitemap
	const sm = await fetchCached("/sitemap.xml");
	const smBody = readFileSync(join(RAW, "http", safeName("/sitemap.xml") + (existsSync(rawHtmlPath("/sitemap.xml")) ? ".html" : ".txt")), "utf8");
	const sitemapUrls = [...smBody.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim());
	writeJson(join(BASE, "sources", "sitemap.json"), { status: sm.status, count: sitemapUrls.length, urls: sitemapUrls });
	for (const u of sitemapUrls) add(new URL(u).pathname + new URL(u).search, "sitemap");
	await fetchCached("/robots.txt");

	// 2. analytics paths
	const analytics = readJson(join(BASE, "sources", "analytics-pages-12m.json"));
	const skippedPrivate = [];
	for (const [p, views] of analytics.rows) {
		if (p.includes("{id}") || isPrivateOrDisallowed(p)) {
			skippedPrivate.push({ path: p, pageviews: views });
			continue;
		}
		add(p, "analytics");
	}

	// 3. API published posts
	const posts = readJson(join(BASE, "api", "posts.json")).posts;
	for (const p of posts.filter((x) => x.status === "confirmed")) add(new URL(p.web_url).pathname, "api");

	// 3b. API content tags: archive filter chips are buttons, so some tag pages have no <a> to crawl.
	for (const t of readJson(join(BASE, "api", "content_tags.json"), [])) if (t.slug) add(`/t/${t.slug}`, "api-content-tag");

	// 4. known pages + crawl roots + 404 probe
	for (const p of ["/", "/archive", "/authors", "/recommendations", "/subscribe", "/tags", "/upgrade"]) add(p, "known");
	add(PROBE_404, "probe-404");

	// 5. BFS crawl from "/"
	const queue = ["/", ...[...sources.keys()].filter((b) => kindOf(b) === "tag")];
	const crawled = new Set();
	const fetched = new Map();
	while (queue.length) {
		const p = queue.shift();
		if (crawled.has(p)) continue;
		crawled.add(p);
		const meta = await fetchCached(p);
		fetched.set(p, meta);
		if (meta.status !== 200 || meta.offsite) continue;
		if (!CRAWL_KINDS.has(kindOf(p))) continue;
		const html = rawHtml(p);
		if (!html) continue;
		for (const l of crawlLinks(html, p)) {
			const b = add(l, "crawl");
			if (!crawled.has(b) && CRAWL_KINDS.has(kindOf(b))) queue.push(b);
		}
		if (crawled.size % 25 === 0) log(`inventory: crawled ${crawled.size}, queue ${queue.length}, requests ${stats.siteRequests}`);
	}

	const pageEchoes = new Set();
	// 6. End-of-pagination probes: the page after the last ?page=N of each listing.
	const paged = new Map();
	for (const b of sources.keys()) {
		const u = new URL(b, SITE);
		const n = Number(u.searchParams.get("page") || 1);
		if (!["archive", "tag", "author"].includes(kindOf(u.pathname))) continue;
		paged.set(u.pathname, Math.max(paged.get(u.pathname) || 1, n));
	}
	const postSlugs = (pq) => {
		const html = rawHtml(pq);
		if (!html) return [];
		const $ = cheerio.load(html);
		return $('a[href*="/p/"]').map((_, a) => $(a).attr("href").replace(/^.*\/p\//, "")).get().sort().join(" ");
	};
	for (const [path, last] of paged) {
		// Probe the page after the last one seen. Stop when it 404s, has no posts, or repeats the
		// previous page (author pages ignore ?page=N and return page 1 again).
		let n = last + 1;
		await fetchCached(last === 1 ? path : `${path}?page=${last}`);
		let prev = postSlugs(last === 1 ? path : `${path}?page=${last}`);
		for (; n < 60; n++) {
			const probe = `${path}?page=${n}`;
			const meta = await fetchCached(probe);
			fetched.set(probe, meta);
			add(probe, "pagination-end-probe");
			if (meta.status !== 200) break;
			const cur = postSlugs(probe);
			if (!cur || cur === prev) {
				pageEchoes.add(probe);
				break;
			}
			prev = cur;
		}
	}

	// 7. Fetch every base URL not yet fetched, then every twin.
	const bases = [...sources.keys()].sort();
	let i = 0;
	for (const b of bases) {
		if (!fetched.has(b)) fetched.set(b, await fetchCached(b));
		if (++i % 50 === 0) log(`inventory: fetched ${i}/${bases.length} bases, requests ${stats.siteRequests}`);
	}
	const twins = new Map();
	i = 0;
	for (const b of bases) {
		const t = twinOf(b);
		if (!t) continue;
		twins.set(b, await fetchCached(t));
		if (++i % 50 === 0) log(`inventory: fetched ${i} twins, requests ${stats.siteRequests}`);
	}

	// 8. Assemble urls.json
	const summarize = (m) =>
		m && {
			status: m.status,
			redirects: m.chain.map((c) => ({ from: new URL(c.url).pathname + new URL(c.url).search, status: c.status, to: c.location })),
			final_url: m.final_url,
			error: m.error || null,
		};
	const apiBySlug = new Map(posts.map((p) => [p.slug, p]));
	const referrers = (b) => {
		const out = [];
		const needles = [`href="${b}"`, `href="${SITE}${b}"`, `href="${decodeURIComponent(b)}"`, `href="${SITE}${decodeURIComponent(b)}"`];
		for (const f of readdirSync(join(RAW, "http"))) {
			if (!f.endsWith(".html") || f.includes("~slash")) continue;
			const h = readFileSync(join(RAW, "http", f), "utf8");
			if (needles.some((n) => h.includes(n))) {
				const meta = readJson(join(RAW, "http", f.replace(/\.html$/, ".meta.json")), null);
				if (meta) out.push(meta.path);
			}
		}
		return out.sort();
	};
	const ctx = { apiBySlug, referrers };
	const entries = bases.map((b) => {
		const m = fetched.get(b);
		const t = twins.get(b);
		const kind = kindOf(b);
		return {
			path: b,
			url: SITE + b,
			kind,
			sources: [...sources.get(b)].sort(),
			variants_seen: [...variantsSeen.get(b)].sort(),
			...summarize(m),
			twin: t ? { path: twinOf(b), ...summarize(t) } : null,
			explanation: pageEchoes.has(b) ? "end-of-pagination probe: ?page=N is ignored here and page 1 is served again (no pagination)" : explain(b, kind, m, t, sources.get(b), ctx),
		};
	});
	const byKind = {};
	for (const e of entries) byKind[e.kind] = (byKind[e.kind] || 0) + 1;
	const byStatus = {};
	for (const e of entries) byStatus[e.status ?? "error"] = (byStatus[e.status ?? "error"] || 0) + 1;
	writeJson(join(BASE, "urls.json"), {
		captured_at: new Date().toISOString(),
		site: SITE,
		counts: { total: entries.length, by_kind: byKind, by_status: byStatus },
		gaps: [
			"Search Console Pages export not available yet; Search Console URLs are not part of this inventory.",
			`${skippedPrivate.length} analytics paths were not requested because they are private, per-user or robots-disallowed (listed in not_requested), plus 467 per-subscriber /subscribe/{id}/preferences|manage rows recorded only as an aggregate in sources/analytics-pages-12m.json.`,
		],
		not_requested: skippedPrivate,
		urls: entries,
	});
	log(`inventory: ${entries.length} URLs, by kind ${JSON.stringify(byKind)}, by status ${JSON.stringify(byStatus)}, site requests ${stats.siteRequests}`);
}

/** Why a URL is not a plain 200. null means nothing to explain; "UNEXPLAINED: ..." flags a real fetch error. */
function explain(b, kind, m, t, srcs, ctx) {
	const s = srcs;
	const notes = [];
	const apiPost = kind === "post" ? ctx.apiBySlug.get(b.slice(3)) : null;
	if (!m || m.error || m.status == null) {
		if (m?.offsite) notes.push(`redirects off-site to ${m.final_url}`);
		else return `UNEXPLAINED: fetch error ${m?.error ?? "missing"}`;
	} else if (m.chain.length) {
		notes.push(`redirect ${m.chain.map((c) => c.status).join("→")} to ${m.final_url}`);
	}
	if (m?.status === 404) {
		if (s.has("probe-404")) notes.push("intentional 404 probe");
		else if (s.has("pagination-end-probe") && s.size === 1) notes.push("end-of-pagination probe: page past the last listing page");
		else if (apiPost && apiPost.platform === "email") notes.push("email-only post (beehiiv platform=email): published as a newsletter only, never on the web; the API still reports a web_url");
		else if (s.has("crawl") && !s.has("sitemap") && !s.has("api")) {
			const refs = ctx.referrers(b);
			notes.push(`broken internal link on the live site (href in post content), linked from ${refs.length ? refs.join(", ") : "a crawled page"}`);
		} else if (s.has("sitemap") && kind === "author" && !s.has("crawl")) notes.push("listed in beehiiv's sitemap but the author page 404s (author with no visible web posts); sitemap defect");
		else if (s.has("api-content-tag") && !s.has("crawl") && !s.has("sitemap")) notes.push("content tag exists in beehiiv but has no tag page (no published web posts carry it)");
		else if (!s.has("sitemap") && !s.has("api") && !s.has("crawl")) notes.push("analytics-only path that no longer resolves (deleted, renamed, draft preview or wrong-case slug)");
		else notes.push("UNEXPLAINED: 404 for a URL listed by sitemap/API/crawl");
	} else if (m?.status === 200 && kind === "author" && /^\/authors\/[0-9a-f-]{36}$/.test(b)) {
		notes.push("legacy author-ID URL: serves the author page (200) with a canonical to the /authors/<slug> URL");
	} else if (m?.status && m.status !== 200) {
		notes.push(m.status >= 500 ? `UNEXPLAINED: server error ${m.status}` : `status ${m.status}`);
	}
	if (t) {
		if (t.error || t.status == null) {
			if (!t.offsite) notes.push(`twin: UNEXPLAINED fetch error ${t.error}`);
		} else if (t.chain.length) notes.push(`twin redirects ${t.chain.map((c) => c.status).join("→")} to ${t.final_url}`);
		else if (t.status === 200) notes.push("twin serves 200 directly (no redirect)");
		else notes.push(`twin status ${t.status}`);
	}
	return notes.length ? notes.join("; ") : null;
}

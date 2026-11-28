#!/usr/bin/env node
// WP 2.1: beehiiv -> EmDash content import (also loads the WP 1.4 fixture with --fixture).
//
//   node scripts/import/import.mjs --dry-run              convert and report, write nothing
//   node scripts/import/import.mjs --fixture              the 20 fixture posts only
//   node scripts/import/import.mjs                        every post
//   node scripts/import/import.mjs --slugs=a,b --refresh  re-fetch beehiiv, only these slugs
//
// Idempotent: a ledger (exports/import-ledger-<host>.json, git-ignored) maps beehiiv
// IDs, image URLs, bylines and tags to EmDash IDs plus a hash of each post's source.
// A re-run with unchanged source creates and updates nothing (check C14). A run that
// stops resumes from the ledger.
//
// Rules from the plan: confirmed posts are published with their original date;
// drafts and archived posts import as drafts and are never published. Email-only
// posts are published only if the baseline shows the live site serving them.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { emdashClient } from "../lib/emdash-api.mjs";
import { loadEnv } from "../lib/env.mjs";
import { convertPost, originalImageUrl, parseHeader, ptToText } from "./convert.mjs";
import { FIXTURE_SLUGS } from "./fixture.mjs";
import { readBaseline } from "./baseline.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const env = loadEnv(ROOT);
const args = Object.fromEntries(
	process.argv.slice(2).map((a) => {
		const [k, v] = a.replace(/^--/, "").split("=");
		return [k, v ?? true];
	}),
);
const DRY = !!args["dry-run"];
const api = DRY ? null : emdashClient(env);
const host = new URL(env.EMDASH_SITE_URL).host;
const EXPORTS = resolve(ROOT, "exports");
mkdirSync(EXPORTS, { recursive: true });
const LEDGER_FILE = resolve(EXPORTS, `import-ledger-${host}.json`);
const ledger = existsSync(LEDGER_FILE)
	? JSON.parse(readFileSync(LEDGER_FILE, "utf8"))
	: { posts: {}, media: {}, bylines: {}, tags: {}, runs: [] };
const saveLedger = () => writeFileSync(LEDGER_FILE, JSON.stringify(ledger, null, 1));
const baseline = readBaseline(ROOT);
const stats = { created: 0, updated: 0, published: 0, unchanged: 0, skipped: 0, mediaUploaded: 0, mediaReused: 0, bylinesCreated: 0, tagsCreated: 0, htmlBlocks: 0, errors: [] };

// ---- beehiiv source -----------------------------------------------------

async function beehiivGet(path) {
	const url = `https://api.beehiiv.com/v2/publications/${env.BEEHIIV_PUBLICATION_ID}${path}`;
	for (let attempt = 0; attempt < 8; attempt++) {
		const res = await fetch(url, { headers: { Authorization: `Bearer ${env.BEEHIIV_API_KEY}` } });
		const json = await res.json().catch(() => null);
		// 202 "processing" means beehiiv is still rendering content; 429 is the rate limit.
		if (res.ok && res.status !== 202 && Array.isArray(json?.data)) return json;
		await new Promise((r) => setTimeout(r, 1500 * 2 ** attempt));
	}
	throw new Error(`beehiiv ${path} kept failing`);
}

async function loadSource() {
	const cache = resolve(EXPORTS, "beehiiv-posts.json");
	if (existsSync(cache) && !args.refresh) return JSON.parse(readFileSync(cache, "utf8"));
	const all = [];
	for (const status of ["confirmed", "draft", "archived"]) {
		for (let page = 1; ; page++) {
			const j = await beehiivGet(`/posts?status=${status}&limit=50&page=${page}&expand=free_web_content`);
			all.push(...j.data);
			if (page >= j.total_pages) break;
		}
	}
	writeFileSync(cache, JSON.stringify(all));
	return all;
}

// ---- helpers ------------------------------------------------------------

const slugify = (s) =>
	s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
const sha = (v) => createHash("sha256").update(typeof v === "string" ? v : JSON.stringify(v)).digest("hex");
const iso = (unix) => (unix ? new Date(unix * 1000).toISOString() : undefined);

async function uploadMedia(url, alt = "") {
	const src = originalImageUrl(url);
	const hit = ledger.media[src];
	if (hit) {
		stats.mediaReused++;
		return hit;
	}
	if (DRY) return { id: `dry:${sha(src).slice(0, 8)}`, url: src };
	let res;
	for (let i = 0; i < 4; i++) {
		res = await fetch(src, { headers: { "User-Agent": "LamaticLabsMigrationBot/1.0 (+https://labs.lamatic.ai; import)" } });
		if (res.ok) break;
		await new Promise((r) => setTimeout(r, 1000 * 2 ** i));
	}
	if (!res.ok) throw new Error(`download ${res.status} for ${src}`);
	const type = res.headers.get("content-type")?.split(";")[0] || "application/octet-stream";
	const bytes = Buffer.from(await res.arrayBuffer());
	let name = decodeURIComponent(basename(new URL(src).pathname)) || "image";
	if (!/\.[a-z0-9]{2,5}$/i.test(name)) name += `.${type.split("/")[1]?.replace("jpeg", "jpg") || "bin"}`;
	const form = new FormData();
	form.append("file", new Blob([bytes], { type }), name);
	if (alt) form.append("alt", alt);
	form.append("deduplicate", "true");
	const data = await api.post("/media", form);
	const item = data.item ?? data;
	const entry = { id: item.id, url: item.url ?? `/_emdash/api/media/file/${item.storageKey}`, width: item.width ?? undefined, height: item.height ?? undefined, mimeType: item.mimeType };
	ledger.media[src] = entry;
	stats.mediaUploaded++;
	saveLedger();
	return entry;
}

async function ensureTag(slugOrName) {
	const label = baseline.tagLabel(slugOrName);
	const slug = baseline.tagSlug(slugOrName) ?? slugify(slugOrName);
	if (ledger.tags[slug]) return slug;
	if (DRY) return slug;
	const terms = await api.get("/taxonomies/tag/terms");
	const list = terms.terms ?? terms.items ?? terms;
	if (!list.find((t) => t.slug === slug)) {
		await api.post("/taxonomies/tag/terms", { slug, label });
		stats.tagsCreated++;
	}
	ledger.tags[slug] = { label };
	saveLedger();
	return slug;
}

async function ensureByline(name, headerAuthor) {
	const info = baseline.author(name) ?? {};
	const slug = info.slug ?? headerAuthor?.slug ?? slugify(name);
	if (ledger.bylines[slug]) return ledger.bylines[slug].id;
	if (DRY) return `dry:${slug}`;
	const found = await api.mcp("byline_list", { search: slug, limit: 50 });
	const items = found.items ?? found.bylines ?? found;
	let byline = (Array.isArray(items) ? items : []).find((b) => b.slug === slug);
	if (!byline) {
		const avatarUrl = info.avatar ?? headerAuthor?.avatar;
		const avatar = avatarUrl ? await uploadMedia(avatarUrl, name) : null;
		byline = await api.mcp("byline_create", {
			slug,
			displayName: info.name ?? name,
			bio: info.bio ?? null,
			avatarMediaId: avatar?.id ?? null,
			isGuest: info.isGuest ?? false,
		});
		byline = byline.item ?? byline.byline ?? byline;
		stats.bylinesCreated++;
	}
	ledger.bylines[slug] = { id: byline.id, name };
	saveLedger();
	return byline.id;
}

/** Swap pending image refs for uploaded media, recursively (images, link cards, html blocks). */
async function resolveImages(blocks) {
	for (const b of blocks) {
		if (b._type === "image" && b.asset?._ref?.startsWith("pending:")) {
			let m;
			try {
				m = await uploadMedia(b.asset.url, b.alt);
			} catch (e) {
				// The source host is gone (expired signed URL, retired blog): the image is
				// already broken on beehiiv too. Keep the original reference as plain HTML so
				// the page matches the live site, and report it.
				const src = b.asset.url;
				const esc = (v) => String(v ?? "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
				for (const k of Object.keys(b)) delete b[k];
				Object.assign(b, { _type: "htmlBlock", _key: `dead${Math.random().toString(36).slice(2, 8)}`, html: `<figure class="dead-image"><img src="${esc(src)}" alt="" loading="lazy"></figure>` });
				stats.errors.push(`dead source image kept as external link: ${e.message}`);
				continue;
			}
			b.asset = { _ref: m.id, url: m.url };
			if (!b.width && m.width) b.width = m.width;
			if (!b.height && m.height) b.height = m.height;
		} else if (b._type === "linkCard" && b.image?._ref?.startsWith("pending:")) {
			try {
				const m = await uploadMedia(b.image.url);
				b.image = { _ref: m.id, url: m.url };
			} catch (e) {
				// Third-party link-card thumbnails can be gone; keep the card without an image.
				stats.errors.push(`link card image skipped: ${e.message}`);
				delete b.image;
			}
		} else if (b._type === "htmlBlock") {
			stats.htmlBlocks++;
			for (const m of b.html.matchAll(/<img[^>]+src="([^"]+)"/g)) {
				const src = m[1].replace(/&amp;/g, "&");
				try {
					const up = await uploadMedia(src);
					b.html = b.html.split(m[1]).join(up.url);
				} catch (e) {
					stats.errors.push(`dead source image kept as external link: ${e.message}`);
				}
			}
		} else if (b._type === "callout") {
			await resolveImages(b.body);
			await resolveImages(b.note);
		}
	}
	return blocks;
}

// ---- per post -----------------------------------------------------------

async function importPost(p) {
	const live = baseline.post(p.slug);
	const publish = p.status === "confirmed" && (p.platform !== "email" || live?.status === 200);
	const sourceHash = sha({ html: p.content?.free?.web ?? "", meta: [p.title, p.subtitle, p.authors, p.content_tags, p.publish_date, p.thumbnail_url, p.meta_default_title, p.meta_default_description, p.subject_line, p.preview_text, p.platform, p.hidden_from_feed, p.status], live: live?.head ?? null, publish, readTime: baseline.readTime(p.slug), v: 2 });
	const prior = ledger.posts[p.id];
	if (prior && prior.sourceHash === sourceHash && (prior.published || !publish)) {
		stats.unchanged++;
		return;
	}

	const html = p.content?.free?.web ?? "";
	const { blocks, unknown } = convertPost(html);
	const header = parseHeader(html);
	if (unknown.length) stats.errors.push(`${p.slug}: ${unknown.length} block(s) kept as HTML`);

	await resolveImages(blocks);
	const hero = p.thumbnail_url ? await uploadMedia(p.thumbnail_url, p.title) : null;

	const bylineIds = [];
	for (const name of p.authors ?? []) {
		const h = header.authors.find((a) => a.name === name);
		bylineIds.push(await ensureByline(name, h));
	}
	const tags = [];
	for (const t of p.content_tags ?? []) tags.push(await ensureTag(t));

	const head = live?.head ?? {};
	const data = {
		title: p.title,
		subtitle: p.subtitle || null,
		content: blocks,
		excerpt: p.subtitle || p.meta_default_description || null,
		featured_image: hero ? { id: hero.id, src: hero.url, alt: p.title, width: hero.width, height: hero.height } : null,
		beehiiv_id: p.id,
		source_modified_at: head["article:modified_time"] ?? iso(p.publish_date) ?? null,
		distribution: p.platform ?? "web",
		email_subject: p.subject_line || null,
		email_preview_text: p.preview_text || null,
		hidden_from_feed: !!p.hidden_from_feed,
		read_time_minutes: baseline.readTime(p.slug),
		primary_tag: tags[0] ?? null,
	};
	const seo = {
		title: head.title ?? p.meta_default_title ?? null,
		description: head.description ?? p.meta_default_description ?? null,
		image: hero?.url ?? null,
	};
	const body = { data, slug: p.slug, bylines: bylineIds.map((bylineId) => ({ bylineId })), seo, taxonomies: { tag: tags } };

	if (DRY) {
		console.log(`DRY  ${p.slug}: ${blocks.length} blocks, ${tags.length} tags, ${bylineIds.length} bylines, publish=${publish}, text=${ptToText(blocks).length} chars`);
		return;
	}

	let id = prior?.emdashId;
	if (!id) {
		// Resume safety: the entry may exist from a run that stopped before saving the ledger.
		try {
			const existing = await api.get(`/content/posts/${encodeURIComponent(p.slug)}`);
			id = existing.item?.id;
		} catch (e) {
			if (e.status !== 404) throw e;
		}
	}
	if (id) {
		const cur = await api.get(`/content/posts/${id}`);
		await api.put(`/content/posts/${id}`, { ...body, _rev: cur._rev, overrideLock: true });
		stats.updated++;
	} else {
		const created = await api.post("/content/posts", { ...body, status: "draft" });
		id = (created.item ?? created).id;
		stats.created++;
	}
	ledger.posts[p.id] = { slug: p.slug, emdashId: id, sourceHash, published: false };
	saveLedger();

	if (publish) {
		const cur = await api.get(`/content/posts/${id}`);
		await api.post(`/content/posts/${id}/publish`, { _rev: cur._rev, publishedAt: iso(p.displayed_date || p.publish_date), overrideLock: true });
		ledger.posts[p.id].published = true;
		stats.published++;
		saveLedger();
	}
}

// ---- run ----------------------------------------------------------------

const startedAt = new Date().toISOString();
if (!DRY && !args["skip-bookmark"]) {
	// D1 Time Travel bookmark before writing, so a bad run can be rolled back (plan step 1).
	try {
		const out = execFileSync("npx", ["wrangler", "d1", "time-travel", "info", "lamatic-labs", "--json"], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
		ledger.runs.push({ startedAt, d1Bookmark: JSON.parse(out).bookmark ?? out.trim() });
	} catch (e) {
		console.error("Could not take a D1 Time Travel bookmark; refusing to import without one. Pass --skip-bookmark to override.");
		process.exit(1);
	}
	saveLedger();
}

// Plan step 5: every beehiiv tag exists before posts reference them, used or not.
for (const t of baseline.allTags()) {
	try {
		await ensureTag(t.slug);
	} catch (e) {
		stats.errors.push(`tag ${t.slug}: ${e.message}`);
	}
}

const all = await loadSource();
let posts = all;
if (args.fixture) posts = all.filter((p) => FIXTURE_SLUGS.includes(p.slug));
if (args.slugs) posts = all.filter((p) => String(args.slugs).split(",").includes(p.slug));
if (args.limit) posts = posts.slice(0, Number(args.limit));
// Oldest first, so ties in "latest" ordering match publish order.
posts.sort((a, b) => (a.publish_date ?? 0) - (b.publish_date ?? 0));

for (const p of posts) {
	try {
		await importPost(p);
	} catch (e) {
		stats.errors.push(`${p.slug}: ${e.message}`);
		console.error(`FAIL ${p.slug}: ${e.message}`);
	}
}

const run = ledger.runs.at(-1);
if (run && !DRY) Object.assign(run, { finishedAt: new Date().toISOString(), selected: posts.length, ...stats, errors: stats.errors.length });
if (!DRY) saveLedger();
console.log(JSON.stringify({ selected: posts.length, ...stats, errors: stats.errors.length }, null, 1));
for (const e of stats.errors.slice(0, 40)) console.log(`  - ${e}`);
const hardFailures = stats.errors.filter((e) => !/kept as HTML|link card image skipped|dead source image/.test(e));
if (hardFailures.length) process.exitCode = 1;

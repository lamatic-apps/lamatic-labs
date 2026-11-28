// Reads what the importer needs from the frozen baseline (baseline/, WP 1.1):
// tag labels and slugs, author slugs/avatars/guest status, and each post's live
// status and head metadata. Every lookup degrades to null when the baseline is
// missing a piece, so the importer still runs (with API-only data) before capture.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const readJson = (f) => {
	try {
		return JSON.parse(readFileSync(f, "utf8"));
	} catch {
		return null;
	}
};

export function readBaseline(root) {
	const dir = resolve(root, "baseline");
	const tags = new Map(); // key: lowercased label or slug -> { slug, label }
	const authors = new Map(); // key: lowercased name -> { slug, name, avatar, bio, isGuest }
	const posts = new Map(); // slug -> { status, head }

	const urls = readJson(resolve(dir, "urls.json"));
	const urlList = Array.isArray(urls) ? urls : (urls?.urls ?? []);
	for (const u of urlList) {
		const path = u.path ?? new URL(u.url).pathname;
		const m = path.match(/^\/p\/([^/]+)\/?$/);
		if (m && !posts.has(m[1])) posts.set(m[1], { status: u.status, head: null });
	}

	const postDir = resolve(dir, "pages/post");
	if (existsSync(postDir)) {
		for (const f of readdirSync(postDir)) {
			const rec = readJson(resolve(postDir, f));
			if (!rec) continue;
			const path = new URL(rec.final_url ?? rec.url).pathname;
			const slug = path.match(/^\/p\/([^/]+)/)?.[1];
			if (!slug) continue;
			const h = rec.head ?? {};
			posts.set(slug, {
				status: rec.status,
				head: {
					title: h.title ?? null,
					description: h.description ?? h["meta:description"] ?? null,
					"article:modified_time": h.article?.modified_time ?? h["article:modified_time"] ?? null,
				},
			});
			// Card/byline data on posts gives author slugs and avatars, and the tag label.
			for (const a of rec.post?.authors ?? rec.authors ?? []) {
				const slugA = a.slug ?? a.href?.split("/authors/")[1]?.replace(/[/?#].*$/, "");
				if (a.name && !authors.has(a.name.toLowerCase())) authors.set(a.name.toLowerCase(), { slug: slugA, name: a.name, avatar: a.avatar ?? a.avatar_url });
			}
			const tag = rec.post?.tag ?? rec.tag;
			if (tag?.label && tag?.href) {
				const s = tag.href.split("/t/")[1]?.replace(/[/?#].*$/, "");
				if (s) tags.set(tag.label.toLowerCase(), { slug: s, label: tag.label });
			}
		}
	}

	const authorDir = resolve(dir, "pages/author");
	if (existsSync(authorDir)) {
		for (const f of readdirSync(authorDir)) {
			const rec = readJson(resolve(authorDir, f));
			const slug = new URL(rec?.final_url ?? rec?.url ?? "http://x/").pathname.match(/^\/authors\/([^/]+)/)?.[1];
			const name = rec?.author?.name ?? rec?.profile?.name;
			if (slug && name) {
				const prev = authors.get(name.toLowerCase()) ?? {};
				authors.set(name.toLowerCase(), { ...prev, slug, name, avatar: rec.author?.avatar ?? rec.profile?.avatar ?? prev.avatar, bio: rec.author?.bio ?? rec.profile?.bio ?? null, isGuest: rec.author?.isGuest ?? rec.profile?.isGuest });
			}
		}
	}

	// beehiiv's own tag and author lists (captured from the API into baseline/api/).
	// Author pages live at /authors/<slugified name> ("Ian D'souza" -> ian-d-souza).
	const slugify = (x) => x.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
	for (const t of readJson(resolve(dir, "api/content_tags.json")) ?? []) {
		tags.set(t.display.toLowerCase(), { slug: t.slug, label: t.display, description: t.description || null });
	}
	for (const a of readJson(resolve(dir, "api/authors.json")) ?? []) {
		const k = a.name.toLowerCase();
		const prev = authors.get(k) ?? {};
		// Where a name exists as both a workspace user and a guest, prefer the entry with a photo.
		if (prev.avatar && !a.bio_image_url) continue;
		authors.set(k, { ...prev, slug: prev.slug ?? slugify(a.name), name: a.name, avatar: a.bio_image_url ?? prev.avatar ?? null, bio: a.bio ?? prev.bio ?? null, isGuest: a.type === "guest_author" });
	}

	// beehiiv's "N min read" per post, from every card on every captured listing.
	const readTimes = new Map();
	const pagesDir = resolve(dir, "pages");
	if (existsSync(pagesDir)) {
		for (const kind of readdirSync(pagesDir)) {
			const kdir = resolve(pagesDir, kind);
			for (const f of readdirSync(kdir)) {
				if (!f.endsWith(".json")) continue;
				for (const c of readJson(resolve(kdir, f))?.cards ?? []) {
					const m = String(c.read_time_text ?? "").match(/(\d+)\s*min/);
					if (c.slug && m && !readTimes.has(c.slug)) readTimes.set(c.slug, Number(m[1]));
				}
			}
		}
	}

	const tagIndex = (k) => tags.get(String(k).toLowerCase()) ?? [...tags.values()].find((t) => t.slug === k);
	return {
		available: urlList.length > 0,
		post: (slug) => posts.get(slug) ?? null,
		author: (name) => authors.get(String(name).toLowerCase()) ?? null,
		readTime: (slug) => readTimes.get(slug) ?? null,
		allTags: () => [...new Map([...tags.values()].map((t) => [t.slug, t])).values()],
		tagSlug: (k) => tagIndex(k)?.slug ?? null,
		tagLabel: (k) => tagIndex(k)?.label ?? String(k).replace(/\b\w/g, (c) => c.toUpperCase()),
	};
}

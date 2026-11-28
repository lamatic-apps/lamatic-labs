// Step "api": publication, posts (all statuses), authors, content tags, segments from the beehiiv API (read-only).
import { existsSync } from "node:fs";
import { join } from "node:path";
import { BASE, RAW, FORCE, log, writeJson, readJson } from "../lib/common.mjs";
import { bh, bhAll, pubId } from "../lib/beehiiv.mjs";

const POST_FIELDS = [
	"id", "title", "subtitle", "slug", "status", "web_url", "platform", "audience", "authors", "content_tags",
	"created", "publish_date", "displayed_date", "meta_default_title", "meta_default_description",
	"thumbnail_url", "hidden_from_feed", "subject_line", "preview_text", "split_tested", "enforce_gated_content",
];
const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, o[k] ?? null]));
const iso = (s) => (s ? new Date(s * 1000).toISOString() : null);

export async function run() {
	const out = join(BASE, "api");
	if (!FORCE && existsSync(join(out, "posts.json"))) {
		log("api: cached (use --force to refetch)");
		return;
	}
	const P = `/publications/${pubId()}`;
	const pub = await bh(P, { expand: "stats" });
	writeJson(join(out, "publication.json"), pub.data);

	const posts = [];
	for (const status of ["confirmed", "draft", "archived"]) {
		const rows = await bhAll(`${P}/posts`, { status, order_by: "publish_date", direction: "desc" });
		log(`api: ${rows.length} ${status} posts`);
		posts.push(...rows);
	}
	const compact = posts.map((p) => ({
		...pick(p, POST_FIELDS),
		created_iso: iso(p.created),
		publish_date_iso: iso(p.publish_date),
		displayed_date_iso: iso(p.displayed_date),
	}));
	writeJson(join(out, "posts.json"), {
		captured_at: new Date().toISOString(),
		counts: Object.fromEntries(["confirmed", "draft", "archived"].map((s) => [s, compact.filter((p) => p.status === s).length])),
		posts: compact,
	});

	// Full web content for published posts, kept raw (git-ignored) for the import and C4.
	const web = await bhAll(`${P}/posts`, { status: "confirmed", expand: "free_web_content", limit: 20 });
	for (const p of web) writeJson(join(RAW, "api", "web", `${p.slug}.json`), { id: p.id, slug: p.slug, content: p.content });
	log(`api: ${web.length} web contents cached`);

	for (const [name, ep] of [
		["authors", "/authors"],
		["content_tags", "/content_tags"],
		["segments", "/segments"],
		["tiers", "/tiers"],
		["custom_fields", "/custom_fields"],
		["post_templates", "/post_templates"],
	]) {
		try {
			const rows = await bhAll(P + ep, {});
			writeJson(join(out, `${name}.json`), rows);
		} catch (e) {
			writeJson(join(out, `${name}.json`), { error: String(e.message) });
		}
	}
	log("api: done");
}

export function loadPosts() {
	return readJson(join(BASE, "api", "posts.json")).posts;
}

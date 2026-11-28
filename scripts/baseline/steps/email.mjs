// Step "email": free_email_content HTML for the last 10 sent posts (platform email or both), with
// text/link/image extraction and a 600px Chromium screenshot of each. Automations: see sources/automations.json.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as cheerio from "cheerio";
import { chromium } from "playwright";
import { BASE, FORCE, log, readJson, writeJson, ensureDir, sha256, normWs } from "../lib/common.mjs";
import { bh, pubId } from "../lib/beehiiv.mjs";

const DIR = join(BASE, "email");

export async function run() {
	const posts = readJson(join(BASE, "api", "posts.json")).posts;
	const sent = posts
		.filter((p) => p.status === "confirmed" && ["email", "both"].includes(p.platform))
		.sort((a, b) => (b.publish_date ?? 0) - (a.publish_date ?? 0))
		.slice(0, 10);
	ensureDir(join(DIR, "raw"));
	ensureDir(join(DIR, "screenshots"));
	const browser = await chromium.launch();
	const ctx = await browser.newContext({ viewport: { width: 600, height: 900 }, deviceScaleFactor: 1 });
	const out = [];
	for (const p of sent) {
		const htmlFile = join(DIR, "raw", `${p.slug}.html`);
		if (FORCE || !existsSync(htmlFile)) {
			const r = await bh(`/publications/${pubId()}/posts/${p.id}`, { expand: "free_email_content" });
			const html = r.data?.content?.free?.email ?? "";
			writeFileSync(htmlFile, html);
		}
		const html = readFileSync(htmlFile, "utf8");
		const $ = cheerio.load(html);
		$("style, script").remove();
		const shot = join(DIR, "screenshots", `${p.slug}.png`);
		if (FORCE || !existsSync(shot)) {
			const page = await ctx.newPage();
			await page.setContent(html, { waitUntil: "load", timeout: 60000 }).catch(() => {});
			await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {});
			await page.screenshot({ path: shot, fullPage: true });
			await page.close();
		}
		const text = normWs($("body").text());
		out.push({
			id: p.id,
			slug: p.slug,
			title: p.title,
			subject_line: p.subject_line,
			preview_text: p.preview_text,
			platform: p.platform,
			publish_date_iso: p.publish_date_iso,
			html_file: `email/raw/${p.slug}.html`,
			html_bytes: Buffer.byteLength(html),
			html_sha256: sha256(html),
			text,
			text_sha256: sha256(text),
			links: $("a[href]").map((_, a) => ({ href: $(a).attr("href"), text: normWs($(a).text()) || null })).get(),
			images: $("img").map((_, i) => ({ src: $(i).attr("src"), alt: $(i).attr("alt") ?? null, width: $(i).attr("width") ?? null })).get(),
			screenshot: { file: `email/screenshots/${p.slug}.png`, width: 600, sha256: sha256(readFileSync(shot)) },
		});
		log(`email: ${p.slug}`);
	}
	await browser.close();
	writeJson(join(DIR, "emails.json"), {
		captured_at: new Date().toISOString(),
		selection: "10 most recent confirmed posts with platform email or both, by publish_date",
		source: "GET /v2/publications/{id}/posts/{post_id}?expand=free_email_content (content.free.email)",
		emails: out,
		automations: { see: "sources/automations.json", active: 0, note: "All 6 beehiiv automations are drafts with 0 enrolled; no automation emails are live." },
	});
}

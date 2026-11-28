// Step "manifest": manifest.json (timestamp, tool versions, counts, gaps, fetch errors, SHA-256 per
// artifact) and reports/<timestamp>/summary.md for the gate H2 reviewer.
import { existsSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { execFileSync } from "node:child_process";
import { BASE, ROOT, SITE, log, readJson, writeJson, ensureDir, sha256, walkFiles, siteGet, stats } from "../lib/common.mjs";
import { PROBE_404 } from "./inventory.mjs";

const pkgVersion = (name) => {
	try {
		return JSON.parse(readFileSync(join(ROOT, "node_modules", name, "package.json"), "utf8")).version;
	} catch {
		return null;
	}
};

async function probe3002() {
	// The Keep Reading "View more" link points at port 3002. Record what a browser would get.
	const ctrl = new AbortController();
	const t = setTimeout(() => ctrl.abort(), 10000);
	try {
		const res = await fetch("https://labs.lamatic.ai:3002/archive", { signal: ctrl.signal, redirect: "manual" });
		return { reachable: true, status: res.status };
	} catch (e) {
		return { reachable: false, error: String(e.cause?.code || e.name || e.message) };
	} finally {
		clearTimeout(t);
	}
}

async function keepReadingDeterminism(postRecords) {
	// Re-request /recommended_posts for up to 5 posts and compare with the captured Keep Reading slugs.
	const sample = postRecords.filter((r) => r.post?.recommended_posts_api?.url && r.post?.keep_reading?.slugs?.length).slice(0, 5);
	const out = [];
	for (const r of sample) {
		const res = await siteGet(SITE + r.post.recommended_posts_api.url);
		let slugs = null;
		try {
			const j = JSON.parse(res.body);
			slugs = JSON.stringify(j).match(/"slug":"([^"]+)"/g)?.map((s) => s.slice(8, -1)) ?? null;
		} catch {}
		out.push({ path: r.path, captured: r.post.keep_reading.slugs, refetched: slugs, same: !!slugs && slugs.slice(0, r.post.keep_reading.slugs.length).join() === r.post.keep_reading.slugs.join() });
	}
	return out;
}

export async function run() {
	const ts = new Date().toISOString();
	const urlsDoc = readJson(join(BASE, "urls.json"));
	const urls = urlsDoc.urls;
	const records = walkFiles(join(BASE, "pages")).filter((f) => f.endsWith(".json"));
	const postRecords = records.filter((f) => f.includes("/pages/post/")).map((f) => readJson(f));
	const listings = readJson(join(BASE, "listings.json"), null);
	const shots = readJson(join(BASE, "screenshots.json"), null);
	const lh = readJson(join(BASE, "lighthouse.json"), null);
	const emails = readJson(join(BASE, "email", "emails.json"), null);
	const audience = readJson(join(BASE, "audience.json"), null);
	const renderLog = readJson(join(BASE, "logs", "render.json"), {});

	// ---- defects (D3)
	const research = listings?.home.sections.find((s) => s.heading === "Research");
	const productUpdates = listings?.home.sections.find((s) => s.heading === "Product Updates");
	const viewMore = postRecords.map((r) => r.post?.keep_reading?.view_more?.href).filter(Boolean);
	const viewMoreHrefs = [...new Set(viewMore)];
	const p3002 = await probe3002();
	const determinism = await keepReadingDeterminism(postRecords);
	const defects = {
		research_explore_all: {
			section: "Research",
			explore_all_hrefs: research?.explore_all.map((e) => e.href) ?? null,
			product_updates_explore_all_hrefs: productUpdates?.explore_all.map((e) => e.href) ?? null,
			confirmed: !!research?.explore_all.some((e) => /\/t\/product-updates/.test(e.href)),
			expected: "/t/research",
		},
		keep_reading_view_more: {
			hrefs: viewMoreHrefs,
			posts_with_link: viewMore.length,
			posts_with_3002: viewMore.filter((h) => h.includes(":3002")).length,
			posts_rendered: postRecords.filter((r) => r.rendered).length,
			port_3002_probe: p3002,
			confirmed: viewMoreHrefs.some((h) => h.includes(":3002")),
			expected: "/archive",
		},
	};

	// ---- fetch errors and non-200s
	const non200 = [];
	for (const u of urls) {
		if (u.status !== 200 || u.redirects.length) non200.push({ path: u.path, status: u.status, final_url: u.final_url, explanation: u.explanation });
		if (u.twin && (u.twin.status !== 200 || u.twin.redirects.length)) non200.push({ path: u.twin.path, status: u.twin.status, final_url: u.twin.final_url, explanation: "trailing-slash twin of " + u.path + (u.twin.redirects.length ? ` (redirect ${u.twin.redirects.map((r) => r.status).join("→")})` : "") });
	}
	const unexplained = urls.filter((u) => (u.explanation || "").includes("UNEXPLAINED")).map((u) => ({ path: u.path, status: u.status, explanation: u.explanation }));
	const renderFailures = renderLog.failures ?? [];
	const brokenLinks = urls.filter((u) => u.status === 404 && u.sources.includes("crawl")).map((u) => ({ path: u.path, sources: u.sources, explanation: u.explanation }));

	// ---- gaps
	const gaps = [
		...(urlsDoc.gaps || []),
		"Search Console data (pages, queries, links) is not available yet; PLAN artifact 8 is pending a human export or service account.",
		"Suppression list: count captured (155 = 130 bad_address + 25 not_deliverable) but not the addresses or their hashes; C13 needs the hashed suppression list from the human-downloaded export.",
		"Automations: all 6 are drafts with 0 enrolled, so there are no active automation emails to capture.",
		"Lighthouse runs load pages like a normal browser and are not held to the 2 req/s crawl limit (12 URLs x 3 runs, sequential, 5 s apart).",
		"Per-subscriber /subscribe/{id}/preferences pages and private community routes were not requested.",
		...(determinism.some((d) => !d.same) ? ["Keep Reading is not deterministic: /recommended_posts returned different posts on a re-request for some posts (see manifest.keep_reading_determinism). C8 should compare Keep Reading by count and card fields, not exact slugs."] : []),
		...(renderFailures.length ? [`${renderFailures.length} pages failed to render in Chromium (see logs/render.json)`] : []),
	];

	// ---- artifacts + hashes (raw/ excluded: it is the git-ignored cache)
	const files = walkFiles(BASE)
		.filter((f) => !relative(BASE, f).startsWith("raw/") && !relative(BASE, f).startsWith("logs/") && relative(BASE, f) !== "manifest.json")
		.sort();
	const artifacts = files.map((f) => ({ file: relative(BASE, f), bytes: statSync(f).size, sha256: sha256(readFileSync(f)) }));
	const countBy = (pred) => artifacts.filter((a) => pred(a.file)).length;
	const byKind = {};
	for (const f of records) {
		const k = relative(join(BASE, "pages"), f).split("/")[0];
		byKind[k] = (byKind[k] || 0) + 1;
	}
	let chromiumVersion = null;
	try {
		const { chromium } = await import("playwright");
		const b = await chromium.launch();
		chromiumVersion = b.version();
		await b.close();
	} catch {}
	const manifest = {
		captured_at: ts,
		site: SITE,
		read_only: "After capture the baseline is read-only; a re-baseline needs human gate H2.",
		tools: {
			node: process.version,
			playwright: pkgVersion("playwright"),
			chromium: chromiumVersion,
			lighthouse: pkgVersion("lighthouse"),
			cheerio: pkgVersion("cheerio"),
			sharp: pkgVersion("sharp"),
			git_commit: (() => {
				try {
					return execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT }).toString().trim();
				} catch {
					return null;
				}
			})(),
		},
		counts: {
			urls: urlsDoc.counts,
			page_records: { total: records.length, by_kind: byKind },
			posts_api: readJson(join(BASE, "api", "posts.json")).counts,
			screenshots: shots?.shots.length ?? 0,
			lighthouse_pages: lh?.pages.length ?? 0,
			emails: emails?.emails.length ?? 0,
			audience_hashes: audience?.hashes.length ?? 0,
			design_files: countBy((f) => f.startsWith("design/")),
			artifact_files: artifacts.length,
		},
		defects,
		keep_reading_determinism: determinism,
		gaps,
		fetch_errors: { unexplained, render_failures: renderFailures, site_requests_this_step: stats.siteRequests },
		broken_internal_links: brokenLinks,
		non_200: non200,
		artifacts,
	};
	writeJson(join(BASE, "manifest.json"), manifest);

	// ---- reviewer summary
	const dir = ensureDir(join(ROOT, "reports", ts.replace(/[:.]/g, "-")));
	const gallery = join(BASE, "screenshots", "gallery.html");
	const kindRows = Object.entries(urlsDoc.counts.by_kind).sort().map(([k, n]) => `| ${k} | ${n} |`).join("\n");
	const statusRows = Object.entries(urlsDoc.counts.by_status).map(([k, n]) => `| ${k} | ${n} |`).join("\n");
	const groupExpl = new Map();
	for (const n of non200) {
		const key = `${n.status ?? "error"} | ${(n.explanation || "").replace(/ to https?:\/\/\S+/g, "").replace(/trailing-slash twin of \S+/, "trailing-slash twin")}`;
		groupExpl.set(key, (groupExpl.get(key) || []).concat(n.path));
	}
	const errRows = [...groupExpl]
		.sort((a, b) => b[1].length - a[1].length)
		.map(([k, paths]) => {
			const [status, expl] = k.split(" | ");
			return `| ${status} | ${expl || "-"} | ${paths.length} | ${paths.slice(0, 4).map((p) => "`" + p + "`").join(", ")}${paths.length > 4 ? ", …" : ""} |`;
		})
		.join("\n");
	const md = `# Baseline capture summary (WP 1.1)

Captured ${ts} from ${SITE}. This is the frozen record every later check compares against.
Reviewer gate: **H2**.

## What was captured

| Item | Count |
| --- | --- |
| URLs in the inventory | ${urlsDoc.counts.total} |
| Page records (one JSON per page) | ${records.length} |
| Published posts in beehiiv (API) | ${manifest.counts.posts_api.confirmed} (+ ${manifest.counts.posts_api.draft} drafts, ${manifest.counts.posts_api.archived} archived) |
| Screenshots | ${manifest.counts.screenshots} |
| Lighthouse pages (3 runs each) | ${manifest.counts.lighthouse_pages} |
| Emails (last 10 sent) | ${manifest.counts.emails} |
| Subscribers hashed (no raw addresses stored) | ${manifest.counts.audience_hashes} |

### URLs by kind

| Kind | URLs |
| --- | --- |
${kindRows}

### URLs by status (base URL, before trailing-slash twins)

| Status | URLs |
| --- | --- |
${statusRows}

## Screenshot gallery

Open [gallery.html](${"file://" + gallery}) in a browser (local file; screenshots are not committed).

## The two known link defects (decision D3)

1. **Home page, Research section, "Explore All"** points at \`${defects.research_explore_all.explore_all_hrefs?.join(", ")}\` — it should point at \`/t/research\`. (Product Updates' own "Explore All" points at \`${defects.research_explore_all.product_updates_explore_all_hrefs?.join(", ")}\`.) Confirmed: **${defects.research_explore_all.confirmed ? "yes" : "no"}**.
2. **Post pages, Keep Reading, "View more"** points at \`${defects.keep_reading_view_more.hrefs.join(", ")}\` on ${defects.keep_reading_view_more.posts_with_3002} of ${defects.keep_reading_view_more.posts_rendered} rendered posts. A browser cannot open it (${defects.keep_reading_view_more.port_3002_probe.reachable ? "status " + defects.keep_reading_view_more.port_3002_probe.status : defects.keep_reading_view_more.port_3002_probe.error}). It should point at \`/archive\`. Confirmed: **${defects.keep_reading_view_more.confirmed ? "yes" : "no"}**.

## Gaps

${gaps.map((g) => "- " + g).join("\n")}

## Fetch errors

Unexplained fetch errors: **${unexplained.length}**.${unexplained.length ? "\n\n" + unexplained.map((u) => `- \`${u.path}\` ${u.status}: ${u.explanation}`).join("\n") : ""}

${brokenLinks.length ? `Broken internal links found on the live site (linked from real pages, return 404):\n\n${brokenLinks.map((b) => `- \`${b.path}\``).join("\n")}\n\n` : ""}Every URL that did not return a plain 200, grouped by reason:

| Status | Reason | URLs | Examples |
| --- | --- | --- | --- |
${errRows}

## Where things are

- Format reference: \`docs/migration/BASELINE.md\`
- Inventory: \`baseline/urls.json\`; per-page records: \`baseline/pages/<kind>/\`; listings: \`baseline/listings.json\`
- Manifest with SHA-256 of every file: \`baseline/manifest.json\`
`;
	writeFileSync(join(dir, "summary.md"), md);
	log(`manifest: ${artifacts.length} artifacts; summary at ${relative(ROOT, join(dir, "summary.md"))}`);
}

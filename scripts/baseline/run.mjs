#!/usr/bin/env node
// Baseline capture (WP 1.1). Usage:
//   node scripts/baseline/run.mjs                  # every step, resuming from cache
//   node scripts/baseline/run.mjs --only=inventory # one step (comma-separate for several)
//   node scripts/baseline/run.mjs --force          # ignore caches and refetch
// Steps run in order; each is idempotent and skips work already on disk unless --force.
import { args, log, stats, safe } from "./lib/common.mjs";

const STEPS = [
	"api", // beehiiv API: posts, authors, tags (needs network + BEEHIIV_API_KEY)
	"inventory", // sitemap + crawl + analytics + API URLs -> urls.json, raw HTML
	"render", // Playwright render of listings and posts -> raw/rendered
	"extract", // per-URL records -> pages/<kind>/*.json (+ image perceptual hashes)
	"listings", // listings.json
	"design", // design/ computed styles, fonts, nav/footer verbatim, assets
	"screenshots", // screenshots/ + screenshots.json + gallery.html
	"lighthouse", // lighthouse.json
	"email", // email/ last 10 sent posts
	"audience", // audience.json (hashed)
	"manifest", // manifest.json + reports/<ts>/summary.md
];

const only = typeof args.only === "string" ? args.only.split(",") : null;
const todo = only ? STEPS.filter((s) => only.includes(s)) : STEPS;
if (only && todo.length !== only.length) {
	console.error(`Unknown step in --only. Steps: ${STEPS.join(", ")}`);
	process.exit(2);
}

for (const step of todo) {
	const t0 = Date.now();
	log(`== ${step}`);
	try {
		const mod = await import(`./steps/${step}.mjs`);
		await mod.run();
	} catch (e) {
		console.error(safe(`step ${step} failed: ${e.stack || e}`));
		process.exit(1);
	}
	log(`== ${step} done in ${((Date.now() - t0) / 1000).toFixed(0)}s (site requests so far: ${stats.siteRequests})`);
}

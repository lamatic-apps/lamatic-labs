// Step "lighthouse": Lighthouse mobile (default emulation + throttling), 3 runs per URL, median by
// performance score, for home, /archive and the 10 most-viewed posts.
// Note: Lighthouse loads pages like a normal browser (unthrottled request bursts to the site). Runs are
// sequential with a pause between them; this is the only step that cannot be held to 2 req/s.
import { existsSync } from "node:fs";
import { join } from "node:path";
import lighthouse from "lighthouse";
import * as chromeLauncher from "chrome-launcher";
import { chromium } from "playwright";
import { BASE, RAW, SITE, FORCE, log, readJson, writeJson, sleep, safeName } from "../lib/common.mjs";
import { topPosts } from "./screenshots.mjs";

const RUNS = 3;
const pick = (lhr) => ({
	performance: lhr.categories.performance?.score ?? null,
	accessibility: lhr.categories.accessibility?.score ?? null,
	best_practices: lhr.categories["best-practices"]?.score ?? null,
	seo: lhr.categories.seo?.score ?? null,
	lcp_ms: lhr.audits["largest-contentful-paint"]?.numericValue ?? null,
	cls: lhr.audits["cumulative-layout-shift"]?.numericValue ?? null,
	tbt_ms: lhr.audits["total-blocking-time"]?.numericValue ?? null,
	fcp_ms: lhr.audits["first-contentful-paint"]?.numericValue ?? null,
	speed_index_ms: lhr.audits["speed-index"]?.numericValue ?? null,
	lcp_element: lhr.audits["largest-contentful-paint-element"]?.details?.items?.[0]?.items?.[0]?.node?.snippet ?? null,
	final_url: lhr.finalDisplayedUrl ?? lhr.finalUrl ?? null,
	warnings: lhr.runWarnings ?? [],
});
const median = (xs) => {
	const s = [...xs].sort((a, b) => a - b);
	return s[Math.floor(s.length / 2)];
};

export async function run() {
	const out = join(BASE, "lighthouse.json");
	const prev = existsSync(out) && !FORCE ? readJson(out) : null;
	const targets = [{ path: "/" }, { path: "/archive" }, ...topPosts(10)];
	const chrome = await chromeLauncher.launch({ chromePath: chromium.executablePath(), chromeFlags: ["--headless=new", "--no-sandbox"] });
	const results = [];
	let lhVersion = null;
	try {
		for (const t of targets) {
			const cached = prev?.pages?.find((p) => p.path === t.path && p.runs?.length === RUNS);
			if (cached) {
				results.push(cached);
				continue;
			}
			const runs = [];
			for (let i = 0; i < RUNS; i++) {
				const r = await lighthouse(SITE + t.path, { port: chrome.port, output: "json", logLevel: "error" }, { extends: "lighthouse:default", settings: { formFactor: "mobile" } });
				lhVersion = r.lhr.lighthouseVersion;
				runs.push(pick(r.lhr));
				writeJson(join(RAW, "lighthouse", `${safeName(t.path)}.run${i + 1}.json`), r.lhr);
				await sleep(5000);
			}
			const perfs = runs.map((r) => r.performance ?? 0);
			const medPerf = median(perfs);
			const medianRun = runs[perfs.indexOf(medPerf)];
			results.push({
				path: t.path,
				url: SITE + t.path,
				pageviews_12m: t.pageviews ?? null,
				median_by: "performance score",
				median: medianRun,
				metric_medians: {
					lcp_ms: median(runs.map((r) => r.lcp_ms)),
					cls: median(runs.map((r) => r.cls)),
					tbt_ms: median(runs.map((r) => r.tbt_ms)),
				},
				runs,
			});
			log(`lighthouse: ${t.path} perf ${medPerf} lcp ${Math.round(medianRun.lcp_ms)}ms`);
		}
	} finally {
		await chrome.kill();
	}
	writeJson(out, {
		captured_at: new Date().toISOString(),
		lighthouse_version: lhVersion ?? prev?.lighthouse_version ?? null,
		chrome: "Playwright Chromium " + chromium.executablePath().split("/").find((s) => /^chromium/.test(s)),
		config: "lighthouse:default, formFactor mobile (Moto G Power emulation, simulated slow 4G throttling)",
		runs_per_url: RUNS,
		pages: results,
	});
}

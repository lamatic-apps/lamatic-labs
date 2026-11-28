// Step "render": load every listing page and post in Chromium so client-rendered parts (Keep Reading,
// home sections, read times) are captured. Writes raw/rendered/<name>.html and <name>.render.json.
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BASE, RAW, SITE, FORCE, args, log, readJson, writeJson, ensureDir, safeName, renderedHtmlPath, stats } from "../lib/common.mjs";
import { launch, newContext, dismissPopups, settle, netLog } from "../lib/browser.mjs";
import { rawHtml, PROBE_404 } from "./inventory.mjs";

const RENDER_KINDS = new Set(["home", "archive", "tag", "author", "page", "post"]);

export function renderTargets() {
	const urls = readJson(join(BASE, "urls.json")).urls;
	return urls
		.filter((u) => (u.status === 200 && !u.redirects.length && RENDER_KINDS.has(u.kind)) || u.path === PROBE_404)
		// Skip aliases: ?page=N echoes, legacy author-ID URLs and wrong-case tag URLs.
		.filter((u) => !/^end-of-pagination probe|legacy author-ID/.test(u.explanation || "") && !(u.kind === "tag" && /[A-Z]/.test(u.path)))
		.map((u) => u.path);
}

export async function renderOne(ctx, path) {
	const page = await ctx.newPage();
	const xhr = [];
	page.on("request", (r) => {
		if (["xhr", "fetch"].includes(r.resourceType())) xhr.push(r.method() + " " + r.url());
	});
	const isPost = path.startsWith("/p/");
	let recommended = null;
	const recP = isPost
		? page
				.waitForResponse((r) => r.url().includes("/recommended_posts"), { timeout: 30000 })
				.then(async (r) => {
					recommended = { url: new URL(r.url()).pathname + new URL(r.url()).search, status: r.status(), body: await r.json().catch(() => null) };
				})
				.catch(() => {})
		: Promise.resolve();
	const resp = await page.goto(SITE + path, { waitUntil: "domcontentloaded", timeout: 60000 });
	await page.waitForLoadState("load", { timeout: 30000 }).catch(() => {});
	await recP;
	if (isPost) {
		// Wait until the Keep Reading block shows post links (or give up after 10s; recorded as empty).
		await page
			.waitForFunction(() => {
				const h = [...document.querySelectorAll("h3")].find((x) => x.textContent.trim() === "Keep Reading");
				return !h || h.parentElement.querySelectorAll('a[href^="/p/"]').length > 0;
			}, null, { timeout: 10000 })
			.catch(() => {});
	}
	await page.waitForTimeout(1500);
	const popups = await dismissPopups(page);
	await settle(page);
	// Some popups appear on a timer or on scroll; check again after scrolling.
	const popups2 = await dismissPopups(page);
	const html = await page.content();
	await page.close();
	return { status: resp?.status() ?? null, html, popups: [...new Set([...popups, ...popups2])], xhr, recommended };
}

export async function run() {
	let targets = args.path ? String(args.path).split(",") : renderTargets();
	if (args.limit) targets = targets.slice(0, Number(args.limit));
	const todo = targets.filter((p) => FORCE || !existsSync(renderedHtmlPath(p)));
	log(`render: ${targets.length} targets, ${todo.length} to render`);
	if (!todo.length) return;
	ensureDir(join(RAW, "rendered"));
	const { browser, ua } = await launch();
	const docs = new Map();
	for (const p of todo) {
		const h = rawHtml(p);
		if (h && p !== PROBE_404) docs.set(SITE + p, h);
	}
	const ctx = await newContext(browser, ua, { docs });
	let done = 0;
	const failures = [];
	const worker = async () => {
		while (todo.length) {
			const p = todo.shift();
			for (let attempt = 0; attempt < 3; attempt++) {
				try {
					const r = await renderOne(ctx, p);
					writeFileSync(renderedHtmlPath(p), r.html);
					writeJson(join(RAW, "rendered", safeName(p) + ".render.json"), { path: p, status: r.status, popups: r.popups, xhr: r.xhr, recommended: r.recommended, ua });
					break;
				} catch (e) {
					if (attempt === 2) failures.push({ path: p, error: String(e.message || e).slice(0, 300) });
				}
			}
			if (++done % 20 === 0) log(`render: ${done} done, site requests ${stats.siteRequests}, live ${netLog.siteLive}, asset-cache ${netLog.assetCache}`);
		}
	};
	await Promise.all([worker(), worker(), worker()]);
	await browser.close();
	const prev = readJson(join(BASE, "logs", "render.json"), {});
	writeJson(join(BASE, "logs", "render.json"), {
		...prev,
		last_run: new Date().toISOString(),
		ua,
		failures,
		blocked_requests: Object.fromEntries([...netLog.blocked].sort()),
		site_xhr_paths: Object.fromEntries([...netLog.xhr].sort().slice(0, 500)),
	});
	log(`render: done, ${failures.length} failures`);
}

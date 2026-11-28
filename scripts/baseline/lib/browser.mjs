// Playwright wiring shared by render, screenshots and design.
// Every request to labs.lamatic.ai goes through the same 2 req/s limiter as the HTTP crawl.
// Hashed static assets (/assets/*) are cached on disk so each is fetched once per capture.
// Tracking beacons are answered locally with 204 so the capture doesn't pollute beehiiv analytics.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";
import { RAW, HOST, UA, siteSlot, stats, ensureDir, sha1, readJson, writeJson } from "./common.mjs";

export const BROWSER_UA_MODE = process.env.BASELINE_BROWSER_UA || "chrome+bot";
// Default: Chromium's own UA with our bot token appended, so the site renders what people see while
// the request stays identifiable. (A UA containing only the bot token may trip beehiiv's isCrawler.)

const TRACKING = [
	/\/(page_view|visit_token|nectar_analytics|post_insights|posts_insights|nectar|events?|track|pixel)(\/|\?|$)/i,
	/\/cdn-cgi\/(rum|challenge-platform|content)/,
	/\/beacon/i,
];
const BLOCK_HOSTS = [
	/(^|\.)google-analytics\.com$/, /(^|\.)googletagmanager\.com$/, /(^|\.)facebook\.(com|net)$/, /(^|\.)doubleclick\.net$/,
	/(^|\.)hotjar\.com$/, /(^|\.)segment\.(io|com)$/, /(^|\.)sentry\.io$/, /(^|\.)datadoghq\.com$/, /(^|\.)clarity\.ms$/,
	/(^|\.)linkedin\.com$/, /(^|\.)licdn\.com$/, /(^|\.)twitter\.com$/, /(^|\.)ads-twitter\.com$/, /(^|\.)reddit\.com$/,
	/(^|\.)tiktok\.com$/, /(^|\.)posthog\.com$/, /(^|\.)stytch\.com$/, /(^|\.)cloudflareinsights\.com$/,
];

export const netLog = { blocked: new Map(), siteLive: 0, assetCache: 0, documentFromCache: 0, xhr: new Map() };

export async function launch() {
	const browser = await chromium.launch({ headless: true });
	const ua = BROWSER_UA_MODE === "bot" ? UA : undefined;
	let finalUa = ua;
	if (!ua) {
		const tmp = await browser.newContext();
		const pg = await tmp.newPage();
		finalUa = (await pg.evaluate(() => navigator.userAgent)).replace("HeadlessChrome", "Chrome") + " " + UA.split(" ")[0];
		await tmp.close();
	}
	return { browser, ua: finalUa };
}

/**
 * New context with interception. `docs` maps a full URL to cached HTML that should be served for the
 * top-level document (so rendered DOM and the extracted record come from the same response).
 */
export async function newContext(browser, ua, { width = 1440, height = 900, docs = null, reducedMotion = true } = {}) {
	const ctx = await browser.newContext({
		userAgent: ua,
		viewport: { width, height },
		deviceScaleFactor: 1,
		locale: "en-US",
		timezoneId: "UTC",
		reducedMotion: reducedMotion ? "reduce" : "no-preference",
		colorScheme: "light",
	});
	await ctx.route("**/*", async (route) => {
		const req = route.request();
		let u;
		try {
			u = new URL(req.url());
		} catch {
			return route.continue();
		}
		if (BLOCK_HOSTS.some((r) => r.test(u.hostname))) {
			netLog.blocked.set(u.hostname, (netLog.blocked.get(u.hostname) || 0) + 1);
			return route.fulfill({ status: 204, body: "" });
		}
		if (u.host !== HOST) return route.continue();
		if (req.method() !== "GET" && req.method() !== "HEAD") {
			// Never send writes to the live site from a capture run.
			const k = `${u.host}${u.pathname} (${req.method()})`;
			netLog.blocked.set(k, (netLog.blocked.get(k) || 0) + 1);
			return route.fulfill({ status: 204, body: "" });
		}
		if (TRACKING.some((r) => r.test(u.pathname))) {
			netLog.blocked.set(u.host + u.pathname.split("/").slice(0, 2).join("/"), (netLog.blocked.get(u.host + u.pathname.split("/").slice(0, 2).join("/")) || 0) + 1);
			return route.fulfill({ status: 204, body: "" });
		}
		if (req.resourceType() === "document" && docs && docs.has(u.toString())) {
			netLog.documentFromCache++;
			return route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: docs.get(u.toString()) });
		}
		const isAsset = req.method() === "GET" && /^\/(assets|fonts|static|_next|build)\//.test(u.pathname);
		const cacheDir = ensureDir(join(RAW, "browser-cache"));
		const key = sha1(req.method() + " " + u.toString());
		const bodyFile = join(cacheDir, key + ".bin");
		const metaFile = join(cacheDir, key + ".json");
		if (isAsset && existsSync(bodyFile) && existsSync(metaFile)) {
			netLog.assetCache++;
			const m = readJson(metaFile);
			return route.fulfill({ status: m.status, headers: m.headers, body: readFileSync(bodyFile) });
		}
		await siteSlot();
		stats.siteRequests++;
		netLog.siteLive++;
		if (!isAsset && req.resourceType() !== "document") netLog.xhr.set(u.pathname + u.search, (netLog.xhr.get(u.pathname + u.search) || 0) + 1);
		try {
			const resp = await route.fetch();
			if (isAsset && resp.status() === 200) {
				const body = await resp.body();
				const headers = resp.headers();
				delete headers["content-encoding"];
				delete headers["content-length"];
				writeFileSync(bodyFile, body);
				writeJson(metaFile, { status: 200, headers });
				return route.fulfill({ status: 200, headers, body });
			}
			return route.fulfill({ response: resp });
		} catch {
			return route.abort();
		}
	});
	return ctx;
}

/** CSS used to neutralise beehiiv's subscribe popup/modal consistently in every capture. */
export const HIDE_POPUP_CSS = `
[role="dialog"], [aria-modal="true"], [data-testid*="modal" i], [class*="SlideUpModal"], [id*="headlessui-portal"],
#subscribe-popup, .subscribe-popup { display: none !important; }
html, body { overflow: auto !important; }
`;

export async function dismissPopups(page) {
	// 1) Press Escape (closes Radix/Headless dialogs), 2) click any visible close button inside a dialog,
	// 3) inject CSS that hides any remaining dialog. Returns what was found, for the record.
	const found = await page.evaluate(() =>
		[...document.querySelectorAll('[role="dialog"], [aria-modal="true"]')].map((d) => (d.innerText || "").replace(/\s+/g, " ").trim().slice(0, 120)),
	);
	if (found.length) {
		await page.keyboard.press("Escape").catch(() => {});
		await page
			.locator('[role="dialog"] button[aria-label*="close" i], [role="dialog"] button:has-text("×"), [role="dialog"] button:has-text("No thanks")')
			.first()
			.click({ timeout: 1000 })
			.catch(() => {});
	}
	await page.addStyleTag({ content: HIDE_POPUP_CSS }).catch(() => {});
	return found;
}

/** Scroll to the bottom in steps so lazy images and client sections load, then back to top. */
export async function settle(page, { maxMs = 15000 } = {}) {
	await page.evaluate(async (maxMs) => {
		const t0 = Date.now();
		let y = 0;
		while (y < document.body.scrollHeight && Date.now() - t0 < maxMs) {
			y += Math.round(window.innerHeight * 0.8);
			window.scrollTo(0, y);
			await new Promise((r) => setTimeout(r, 150));
		}
		window.scrollTo(0, 0);
	}, maxMs);
	await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {});
	await page.evaluate(() => document.fonts && document.fonts.ready).catch(() => {});
	await page
		.evaluate(() =>
			Promise.all(
				[...document.images].filter((i) => !i.complete).map((i) => new Promise((r) => { i.onload = i.onerror = r; setTimeout(r, 8000); })),
			),
		)
		.catch(() => {});
}

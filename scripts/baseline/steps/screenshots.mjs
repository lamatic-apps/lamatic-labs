// Step "screenshots": full-page Chromium captures at 1440/768/390 for the pages named in PLAN.md,
// header mega-menus open at 1440 and the mobile menu open at 390, plus a static review gallery.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { BASE, SITE, FORCE, args, log, readJson, writeJson, ensureDir, sha256, safeName } from "../lib/common.mjs";
import { launch, newContext, dismissPopups, settle, HIDE_POPUP_CSS } from "../lib/browser.mjs";
import { rawHtml, PROBE_404 } from "./inventory.mjs";

export const WIDTHS = [1440, 768, 390];
const DIR = join(BASE, "screenshots");
const FREEZE_CSS = `*, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important; }`;

/** Posts ranked by 12-month pageviews, slash and non-slash variants summed. */
export function topPosts(n) {
	const rows = readJson(join(BASE, "sources", "analytics-pages-12m.json")).rows;
	const urls = new Map(readJson(join(BASE, "urls.json")).urls.map((u) => [u.path, u]));
	const views = new Map();
	for (const [p, v] of rows) {
		const m = p.match(/^\/p\/([^/]+)\/?$/);
		if (!m) continue;
		const path = `/p/${m[1]}`;
		views.set(path, (views.get(path) || 0) + v);
	}
	return [...views]
		.filter(([p]) => urls.get(p)?.status === 200 && !urls.get(p).redirects.length)
		.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
		.slice(0, n)
		.map(([path, pageviews]) => ({ path, pageviews }));
}

export function screenshotTargets() {
	const urls = readJson(join(BASE, "urls.json")).urls;
	const listings = existsSync(join(BASE, "listings.json")) ? readJson(join(BASE, "listings.json")) : null;
	const t = [
		{ name: "home", path: "/", group: "home" },
		{ name: "archive", path: "/archive", group: "archive" },
		{ name: "archive-page-2", path: "/archive?page=2", group: "archive" },
	];
	for (const u of urls.filter((u) => u.kind === "tag" && u.status === 200 && !u.redirects.length && !u.path.includes("?")))
		t.push({ name: "tag-" + u.path.slice(3), path: u.path, group: "tag" });
	let authors;
	if (listings) {
		authors = Object.entries(listings.authors)
			.sort((a, b) => b[1].total_cards - a[1].total_cards || a[0].localeCompare(b[0]))
			.slice(0, 3)
			.map(([slug, a]) => ({ slug, path: a.path, posts: a.total_cards }));
	} else authors = [];
	for (const a of authors) t.push({ name: "author-" + a.slug, path: a.path, group: "author", note: `${a.posts} posts` });
	for (const p of topPosts(50)) t.push({ name: "post-" + p.path.slice(3), path: p.path, group: "post", note: `${p.pageviews} pageviews (12 months)` });
	t.push({ name: "404", path: PROBE_404, group: "404" });
	return t;
}

async function shoot(ctx, target, width) {
	const file = join(DIR, String(width), target.name + ".png");
	if (!FORCE && existsSync(file)) return { file, cached: true };
	ensureDir(join(DIR, String(width)));
	const page = await ctx.newPage();
	const resp = await page.goto(SITE + target.path, { waitUntil: "load", timeout: 90000 });
	if (target.path.startsWith("/p/") && target.path !== PROBE_404) {
		await page
			.waitForFunction(() => {
				const h = [...document.querySelectorAll("h3")].find((x) => x.textContent.trim() === "Keep Reading");
				return !h || h.parentElement.querySelectorAll('a[href^="/p/"]').length > 0;
			}, null, { timeout: 15000 })
			.catch(() => {});
	}
	await page.waitForTimeout(1500);
	const popups = await dismissPopups(page);
	await page.addStyleTag({ content: FREEZE_CSS });
	await settle(page);
	const popups2 = await dismissPopups(page);
	await page.waitForTimeout(500);
	await page.screenshot({ path: file, fullPage: true, animations: "disabled" });
	const dims = await page.evaluate(() => ({ h: document.documentElement.scrollHeight }));
	await page.close();
	return { file, status: resp?.status() ?? null, popups: [...new Set([...popups, ...popups2])], height: dims.h };
}

async function menus(browser, ua, docs) {
	const shots = [];
	// Desktop mega menus.
	const ctx = await newContext(browser, ua, { width: 1440, height: 900, docs });
	const page = await ctx.newPage();
	await page.goto(SITE + "/", { waitUntil: "load", timeout: 90000 });
	await page.waitForTimeout(1500);
	await dismissPopups(page);
	await page.addStyleTag({ content: FREEZE_CSS });
	for (const label of ["Product", "Solutions", "Resources"]) {
		const file = join(DIR, "1440", `menu-${label.toLowerCase()}-open.png`);
		const trigger = page.locator("nav").first().getByText(label, { exact: true }).first();
		await trigger.hover().catch(() => {});
		await page.waitForTimeout(600);
		let visible = await page.evaluate((label) => {
			// A panel is open if some element listing the dropdown's items became visible.
			return [...document.querySelectorAll("nav a")].some((a) => a.offsetParent && /Build|Startups|Case Studies/.test(a.textContent) && a.getBoundingClientRect().top > 40);
		}, label);
		if (!visible) {
			await trigger.click().catch(() => {});
			await page.waitForTimeout(600);
			visible = true;
		}
		await page.screenshot({ path: file, fullPage: false });
		shots.push({ name: `menu-${label.toLowerCase()}-open`, path: "/", width: 1440, file, group: "menu", note: "hover on the nav label (click fallback); viewport-only capture" });
		await page.mouse.move(5, 600);
		await page.waitForTimeout(400);
	}
	await ctx.close();
	// Mobile menu.
	const mctx = await newContext(browser, ua, { width: 390, height: 844, docs });
	const m = await mctx.newPage();
	await m.goto(SITE + "/", { waitUntil: "load", timeout: 90000 });
	await m.waitForTimeout(1500);
	await dismissPopups(m);
	await m.addStyleTag({ content: FREEZE_CSS });
	const opened = await m.evaluate(() => {
		const btns = [...document.querySelectorAll("nav button, header button, body > div button")].filter((b) => {
			const r = b.getBoundingClientRect();
			return r.width > 0 && r.height > 0 && r.top < 120;
		});
		const b = btns.find((x) => !x.textContent.trim() || /menu/i.test(x.getAttribute("aria-label") || "")) || btns[0];
		if (b) {
			b.click();
			return { aria: b.getAttribute("aria-label"), text: b.textContent.trim() };
		}
		return null;
	});
	await m.waitForTimeout(800);
	const file = join(DIR, "390", "menu-mobile-open.png");
	ensureDir(join(DIR, "390"));
	await m.screenshot({ path: file, fullPage: false });
	const mobileMenuText = await m.evaluate(() => document.body.innerText.slice(0, 3000));
	shots.push({ name: "menu-mobile-open", path: "/", width: 390, file, group: "menu", note: `tapped header button ${JSON.stringify(opened)}; viewport-only capture` });
	writeJson(join(BASE, "design", "mobile-menu-text.json"), { opened_by: opened, visible_text_after_open: mobileMenuText });
	await mctx.close();
	return shots;
}

function gallery(entries) {
	const groups = [...new Set(entries.map((e) => e.group))];
	const rel = (f) => relative(DIR, f);
	const rows = groups
		.map((g) => {
			const names = [...new Set(entries.filter((e) => e.group === g).map((e) => e.name))];
			return `<h2>${g}</h2>` + names.map((n) => {
				const es = entries.filter((e) => e.name === n);
				const first = es[0];
				return `<section><h3>${n} <small><a href="${SITE + first.path}">${first.path}</a>${first.note ? " · " + first.note : ""}</small></h3><div class="row">${es
					.map((e) => `<figure><a href="${rel(e.file)}"><img loading="lazy" src="${rel(e.file)}"></a><figcaption>${e.width}px</figcaption></figure>`)
					.join("")}</div></section>`;
			}).join("");
		})
		.join("");
	return `<!doctype html><meta charset="utf-8"><title>labs.lamatic.ai baseline screenshots</title>
<style>body{font:14px system-ui;margin:24px;background:#fafafa}h2{margin-top:40px;border-bottom:1px solid #ddd}section{margin:16px 0}
.row{display:flex;gap:16px;align-items:flex-start;overflow-x:auto}figure{margin:0;background:#fff;border:1px solid #ddd;padding:6px}
figure img{width:260px;max-height:700px;object-fit:cover;object-position:top}figcaption{text-align:center;color:#666}small{color:#666;font-weight:normal}</style>
<h1>labs.lamatic.ai baseline screenshots</h1><p>Captured ${new Date().toISOString()} · ${entries.length} images · click a thumbnail for full size. The beehiiv subscribe popup is hidden in every capture (Escape, then CSS that hides [role=dialog]/[aria-modal]).</p>${rows}`;
}

export async function run() {
	let targets = screenshotTargets();
	if (args.limit) targets = targets.slice(0, Number(args.limit));
	const { browser, ua } = await launch();
	const docs = new Map();
	for (const t of targets) {
		const h = rawHtml(t.path);
		if (h && t.path !== PROBE_404) docs.set(SITE + t.path, h);
	}
	const prev = existsSync(join(BASE, "screenshots.json")) ? readJson(join(BASE, "screenshots.json")).shots : [];
	const prevBy = new Map(prev.map((s) => [s.file, s]));
	const entries = [];
	for (const width of WIDTHS) {
		const ctx = await newContext(browser, ua, { width, height: width === 390 ? 844 : width === 768 ? 1024 : 900, docs });
		const queue = [...targets];
		const worker = async () => {
			while (queue.length) {
				const t = queue.shift();
				let r;
				for (let attempt = 0; attempt < 3 && !r; attempt++) {
					try {
						r = await shoot(ctx, t, width);
					} catch (e) {
						if (attempt === 2) log(`screenshots: FAILED ${t.name}@${width}: ${e.message}`);
					}
				}
				if (!r) continue;
				const relFile = relative(BASE, r.file);
				const old = prevBy.get(relFile);
				entries.push({
					name: t.name,
					group: t.group,
					path: t.path,
					url: SITE + t.path,
					width,
					file: relFile,
					sha256: sha256(readFileSync(r.file)),
					status: r.status ?? old?.status ?? null,
					page_height: r.height ?? old?.page_height ?? null,
					popups_dismissed: r.popups ?? old?.popups_dismissed ?? [],
					note: t.note ?? null,
				});
			}
		};
		await Promise.all([worker(), worker()]);
		await ctx.close();
		log(`screenshots: width ${width} done (${entries.length} total)`);
	}
	const menuShots = await menus(browser, ua, docs);
	for (const s of menuShots) entries.push({ ...s, url: SITE + s.path, file: relative(BASE, s.file), sha256: sha256(readFileSync(s.file)) });
	await browser.close();
	const order = new Map(targets.map((t, i) => [t.name, i]));
	entries.sort((a, b) => (order.get(a.name) ?? 999) - (order.get(b.name) ?? 999) || a.name.localeCompare(b.name) || b.width - a.width);
	writeJson(join(BASE, "screenshots.json"), {
		captured_at: new Date().toISOString(),
		browser: "Chromium (Playwright)",
		user_agent: ua,
		widths: WIDTHS,
		popup_handling:
			"After load: press Escape and click a close button if a [role=dialog]/[aria-modal] is open, then inject CSS hiding [role=dialog], [aria-modal=true] and modal portals; repeated after scrolling. Animations/transitions disabled; prefers-reduced-motion; fonts and images awaited; lazy content triggered by scrolling to the bottom before capture.",
		most_viewed_source: "beehiiv website analytics, last 12 months, slash variants summed",
		shots: entries,
	});
	writeFileSync(join(DIR, "gallery.html"), gallery(entries.map((e) => ({ ...e, file: join(BASE, e.file) }))));
	log(`screenshots: ${entries.length} shots; gallery at baseline/screenshots/gallery.html`);
}

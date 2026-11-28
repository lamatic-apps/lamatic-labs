// Step "design": what the rebuild needs to match the look. Computed styles for key elements at 1440 and
// 390, @font-face rules and font sources, theme CSS variables, verbatim header nav and footer, and the
// logo / favicon / hero images downloaded into design/assets/.
import { existsSync, writeFileSync } from "node:fs";
import { join, extname } from "node:path";
import { BASE, SITE, UA, FORCE, log, readJson, writeJson, ensureDir, sha256, sha1 } from "../lib/common.mjs";
import { launch, newContext, dismissPopups, settle } from "../lib/browser.mjs";
import { rawHtml } from "./inventory.mjs";

const DIR = join(BASE, "design");
const PAGES = {
	home: "/",
	archive: "/archive",
	post_quote: "/p/agentic-security",
	post_table_code: "/p/ai-agent-evaluation-framework-2026",
	post_caption_embed: "/p/inside-nvidia-nemotron-3",
	tag: "/t/product-updates",
};

// name -> [page key, in-page locator source]. Each locator returns one element (or null).
const TARGETS = {
	body: ["home", `document.body`],
	page_background: ["home", `document.querySelector('body > div:not(:has(> nav))')`],
	header_bar: ["home", `document.querySelector('body > div:has(> nav) nav')`],
	header_logo: ["home", `document.querySelector('nav a img, nav a svg')?.closest('a')`],
	nav_item_trigger: ["home", `[...document.querySelectorAll('nav div')].find(d => d.children.length <= 2 && d.textContent.trim() === 'Product')`],
	nav_item_link: ["home", `[...document.querySelectorAll('nav a')].find(a => a.textContent.trim() === 'Pricing')`],
	nav_login: ["home", `[...document.querySelectorAll('nav a')].find(a => a.textContent.trim() === 'Login')`],
	nav_cta_get_a_demo: ["home", `[...document.querySelectorAll('nav a')].find(a => a.textContent.trim() === 'Get a Demo')`],
	dropdown_panel: ["home", `(() => { const a = [...document.querySelectorAll('nav a')].find(a => a.href.includes('/product/build')); let p = a; for (let i = 0; i < 6 && p; i++) { p = p.parentElement; if (p && p.querySelectorAll('a').length >= 6) return p; } return a?.parentElement; })()`],
	dropdown_item: ["home", `[...document.querySelectorAll('nav a')].find(a => a.href.includes('/product/build'))`],
	dropdown_item_label: ["home", `(() => { const a = [...document.querySelectorAll('nav a')].find(a => a.href.includes('/product/build')); return [...a.querySelectorAll('*')].find(e => e.children.length === 0 && e.textContent.trim() === 'Build'); })()`],
	dropdown_item_description: ["home", `(() => { const a = [...document.querySelectorAll('nav a')].find(a => a.href.includes('/product/build')); return [...a.querySelectorAll('*')].find(e => e.children.length === 0 && /faster/.test(e.textContent)); })()`],
	hero_section: ["home", `document.querySelectorAll('section')[0]`],
	hero_title: ["home", `document.querySelector('section h1')`],
	hero_tagline: ["home", `document.querySelector('section h1')?.parentElement?.parentElement?.querySelector('p') || [...document.querySelectorAll('section p')][0]`],
	button_subscribe: ["home", `[...document.querySelectorAll('button')].find(b => /subscribe/i.test(b.textContent))`],
	email_input: ["home", `document.querySelector('input[type=email]')`],
	section_heading: ["home", `[...document.querySelectorAll('section h3')].find(h => h.textContent.trim() === 'Latest Posts')`],
	explore_all_link: ["home", `[...document.querySelectorAll('section a')].find(a => /explore all/i.test(a.textContent))`],
	featured_card_large: ["home", `document.querySelectorAll('section')[1]?.querySelector('a[href*="/p/"][aria-label]')`],
	post_card: ["home", `[...document.querySelectorAll('section')].find(s => s.querySelector('h3')?.textContent.trim() === 'Latest Posts')?.querySelector('a[href*="/p/"][aria-label]')`],
	post_card_tag_label: ["home", `[...document.querySelectorAll('section')].find(s => s.querySelector('h3')?.textContent.trim() === 'Latest Posts')?.querySelector('a[aria-label] span[tabindex] p')`],
	post_card_image: ["home", `[...document.querySelectorAll('section')].find(s => s.querySelector('h3')?.textContent.trim() === 'Latest Posts')?.querySelector('a[aria-label] picture img')`],
	post_card_title: ["home", `[...document.querySelectorAll('section')].find(s => s.querySelector('h3')?.textContent.trim() === 'Latest Posts')?.querySelector('a[aria-label] h3')`],
	post_card_subtitle: ["home", `[...document.querySelectorAll('section')].find(s => s.querySelector('h3')?.textContent.trim() === 'Latest Posts')?.querySelector('a[aria-label] h3 + p')`],
	post_card_avatar: ["home", `[...document.querySelectorAll('section')].find(s => s.querySelector('h3')?.textContent.trim() === 'Latest Posts')?.querySelector('a[aria-label] img:not(picture img)')`],
	post_card_author_text: ["home", `[...[...document.querySelectorAll('section')].find(s => s.querySelector('h3')?.textContent.trim() === 'Latest Posts')?.querySelectorAll('a[aria-label] span') || []].find(s => s.children.length === 0 && /,|^[A-Z]/.test(s.textContent) && s.closest('a').querySelector('img:not(picture img)'))`],
	post_card_meta_date: ["home", `[...document.querySelectorAll('a[aria-label] p')].find(p => /^[A-Z][a-z]{2} \\d{1,2}, \\d{4}$/.test(p.textContent.trim()))`],
	post_card_meta_read_time: ["home", `[...document.querySelectorAll('a[aria-label] p')].find(p => /min read$/.test(p.textContent.trim()))`],
	tags_list_link: ["home", `[...document.querySelectorAll('section a[href^="/t/"]')].pop()`],
	footer: ["home", `document.querySelector('body > div.footer')`],
	footer_tagline: ["home", `[...document.querySelectorAll('.footer *')].find(e => e.children.length === 0 && /Distilling/.test(e.textContent))`],
	footer_social_link: ["home", `document.querySelector('.footer a[href*="x.com"], .footer a[href*="linkedin"]')`],
	footer_copyright: ["home", `[...document.querySelectorAll('.footer *')].find(e => e.children.length === 0 && /©/.test(e.textContent))`],
	footer_powered_by: ["home", `[...document.querySelectorAll('.footer a')].find(a => /beehiiv/i.test(a.textContent))`],
	archive_heading: ["archive", `document.querySelector('h1')`],
	archive_subheading: ["archive", `document.querySelector('h1')?.parentElement?.querySelector('p') || document.querySelector('h1')?.nextElementSibling`],
	archive_chip: ["archive", `[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'How-to')`],
	archive_load_more: ["archive", `[...document.querySelectorAll('a, button')].find(b => /load more/i.test(b.textContent))`],
	tag_heading: ["tag", `document.querySelector('h1')`],
	post_breadcrumbs: ["post_quote", `document.querySelector('#content-blocks')?.previousElementSibling?.querySelector('ul')`],
	post_breadcrumb_link: ["post_quote", `document.querySelector('#content-blocks')?.previousElementSibling?.querySelector('ul a')`],
	post_title: ["post_quote", `document.querySelector('h1')`],
	post_subtitle: ["post_quote", `document.querySelector('h1')?.nextElementSibling`],
	post_author_avatar: ["post_quote", `document.querySelector('#content-blocks')?.previousElementSibling?.querySelector('img:not(picture img)')`],
	post_author_name: ["post_quote", `document.querySelector('#content-blocks')?.previousElementSibling?.querySelector('a[href*="/authors/"]')`],
	post_date: ["post_quote", `[...(document.querySelector('#content-blocks')?.previousElementSibling?.querySelectorAll('p') || [])].find(p => /^[A-Z][a-z]{2} \\d{1,2}, \\d{4}$/.test(p.textContent.trim()))`],
	post_tag_link: ["post_quote", `document.querySelector('#content-blocks')?.previousElementSibling?.querySelector('a[href^="/t/"]')`],
	post_hero_image: ["post_quote", `document.querySelector('#content-blocks')?.previousElementSibling?.querySelector('picture img')`],
	post_body_column: ["post_quote", `document.querySelector('#content-blocks')`],
	post_body_paragraph: ["post_quote", `document.querySelector('#content-blocks p.dream-post-content-paragraph')`],
	post_body_link: ["post_quote", `document.querySelector('#content-blocks p a')`],
	post_h2: ["post_quote", `document.querySelector('#content-blocks h2')`],
	post_h3: ["post_table_code", `document.querySelector('#content-blocks h3')`],
	post_h4: ["post_table_code", `document.querySelector('#content-blocks h4')`],
	post_ul: ["post_quote", `document.querySelector('#content-blocks ul')`],
	post_ol: ["post_table_code", `document.querySelector('#content-blocks ol')`],
	post_li: ["post_quote", `document.querySelector('#content-blocks li')`],
	post_blockquote: ["post_quote", `document.querySelector('#content-blocks blockquote') || document.querySelector('#content-blocks .dream-post-content-blockquoteFigure')`],
	post_pull_quote: ["post_quote", `document.querySelector('#content-blocks .dream-post-content-quote')`],
	post_pull_quote_mark: ["post_quote", `[...document.querySelectorAll('#content-blocks .dream-post-content-quote *')].find(e => e.textContent.trim() === '❝')`],
	post_pull_quote_attribution: ["post_quote", `document.querySelector('#content-blocks .dream-post-content-blockquoteFigure small')`],
	post_table: ["post_table_code", `document.querySelector('#content-blocks table')`],
	post_table_th: ["post_table_code", `document.querySelector('#content-blocks th')`],
	post_table_td: ["post_table_code", `document.querySelector('#content-blocks td')`],
	post_code_block: ["post_table_code", `document.querySelector('#content-blocks pre')`],
	post_inline_code: ["post_table_code", `document.querySelector('#content-blocks p code, #content-blocks li code')`],
	post_image: ["post_caption_embed", `document.querySelector('#content-blocks img')`],
	post_caption: ["post_caption_embed", `document.querySelector('#content-blocks .dream-post-content-figcaption')`],
	post_youtube_embed: ["post_caption_embed", `[...document.querySelectorAll('#content-blocks button')].find(b => b.querySelector('img, svg'))?.parentElement`],
	keep_reading_heading: ["post_quote", `[...document.querySelectorAll('h3')].find(h => h.textContent.trim() === 'Keep Reading')`],
	keep_reading_view_more: ["post_quote", `[...document.querySelectorAll('a')].find(a => /view more/i.test(a.textContent))`],
};

const PROPS = [
	"display", "position", "box-sizing", "width", "height", "max-width", "min-height", "font-family", "font-size", "font-weight", "font-style", "line-height", "letter-spacing",
	"text-transform", "text-decoration-line", "text-align", "color", "background-color", "background-image", "background-size", "background-position",
	"padding-top", "padding-right", "padding-bottom", "padding-left", "margin-top", "margin-right", "margin-bottom", "margin-left",
	"border-top-width", "border-top-style", "border-top-color", "border-bottom-width", "border-bottom-color", "border-left-width", "border-left-color",
	"border-radius", "box-shadow", "gap", "column-gap", "row-gap", "grid-template-columns", "flex-direction", "justify-content", "align-items", "opacity", "object-fit", "aspect-ratio",
];

async function collect(page, names) {
	return page.evaluate(
		({ specs, props }) => {
			const out = {};
			for (const [name, src] of specs) {
				let el = null;
				try {
					el = (0, eval)(src);
				} catch {}
				if (!el || !(el instanceof Element)) {
					out[name] = null;
					continue;
				}
				const cs = getComputedStyle(el);
				const r = el.getBoundingClientRect();
				const styles = {};
				for (const p of props) styles[p] = cs.getPropertyValue(p);
				out[name] = {
					tag: el.tagName.toLowerCase(),
					text: (el.innerText || "").replace(/\s+/g, " ").trim().slice(0, 120),
					rect: { x: Math.round(r.x), y: Math.round(r.y + scrollY), w: Math.round(r.width), h: Math.round(r.height) },
					styles,
				};
			}
			return out;
		},
		{ specs: names.map((n) => [n, TARGETS[n][1]]), props: PROPS },
	);
}

async function themeVars(page) {
	return page.evaluate(() => {
		const vars = {};
		const grab = (el, label) => {
			const cs = getComputedStyle(el);
			for (let i = 0; i < cs.length; i++) {
				const p = cs[i];
				if (p.startsWith("--")) (vars[label] ??= {})[p] = cs.getPropertyValue(p).trim();
			}
			// Inline custom properties (beehiiv sets --wt-* and component vars inline).
			const st = el.getAttribute("style") || "";
			for (const m of st.matchAll(/(--[\w-]+)\s*:\s*([^;]+)/g)) (vars[label + " (inline)"] ??= {})[m[1]] = m[2].trim();
		};
		grab(document.documentElement, "html");
		grab(document.body, "body");
		const firstSection = document.querySelector("section");
		if (firstSection) grab(firstSection, "first section");
		return vars;
	});
}

async function navVerbatim(page) {
	return page.evaluate(() => {
		const leafTexts = (el) => [...el.querySelectorAll("*")].filter((e) => e.children.length === 0 && e.textContent.trim()).map((e) => e.textContent);
		const nav = document.querySelector("body > div:has(> nav) nav");
		const items = [];
		const logo = nav.querySelector("a:has(img), a:has(svg)");
		const tops = [...nav.querySelectorAll(".navbar-list > div > div > div, .navbar-list > div > div")].filter((d) => d.parentElement && d.children.length && d.className && /\S/.test(d.textContent) && !d.querySelector(":scope > div > div > div > div > a + a"));
		// Robust approach: every direct "item" container is a div whose first child is a trigger or link.
		const containers = [...nav.querySelectorAll("div")].filter((d) => {
			const first = d.firstElementChild;
			if (!first) return false;
			const isLink = first.tagName === "A" && d.children.length === 1 && first.textContent.trim();
			const isTrigger = first.tagName === "DIV" && d.children.length === 2 && first.textContent.trim() && d.children[1].querySelector("a");
			return isLink || isTrigger;
		});
		for (const c of containers) {
			const first = c.firstElementChild;
			if (first.tagName === "A") {
				items.push({ type: "link", label: first.textContent, href: first.getAttribute("href"), target: first.getAttribute("target"), rel: first.getAttribute("rel") });
			} else {
				const panel = c.children[1];
				items.push({
					type: "dropdown",
					label: first.textContent,
					panel_heading: (() => {
						const t = leafTexts(panel)[0];
						return t === first.textContent ? t : null;
					})(),
					items: [...panel.querySelectorAll("a")].map((a) => {
						const texts = leafTexts(a);
						const img = a.querySelector("img");
						const svg = a.querySelector("svg");
						return {
							label: texts[0] ?? null,
							description: texts[1] ?? null,
							all_text: texts,
							href: a.getAttribute("href"),
							target: a.getAttribute("target"),
							icon_src: img ? img.getAttribute("src") : null,
							icon_svg: !img && svg ? svg.outerHTML : null,
						};
					}),
				});
			}
		}
		return {
			logo: logo ? { href: logo.getAttribute("href"), img: logo.querySelector("img")?.getAttribute("src") ?? null, alt: logo.querySelector("img")?.getAttribute("alt") ?? null, svg: logo.querySelector("svg")?.outerHTML ?? null } : null,
			items,
			all_links: [...nav.querySelectorAll("a")].map((a) => ({ href: a.getAttribute("href"), text: a.textContent, img: a.querySelector("img")?.getAttribute("src") ?? null })),
			all_leaf_text: leafTexts(nav),
		};
	});
}

async function footerVerbatim(page) {
	return page.evaluate(() => {
		const f = document.querySelector("body > div.footer");
		if (!f) return null;
		return {
			leaf_text: [...f.querySelectorAll("*")].filter((e) => e.children.length === 0 && e.textContent.trim()).map((e) => ({ tag: e.tagName.toLowerCase(), text: e.textContent })),
			links: [...f.querySelectorAll("a")].map((a) => ({ href: a.getAttribute("href"), text: a.textContent, aria_label: a.getAttribute("aria-label"), target: a.getAttribute("target"), rel: a.getAttribute("rel"), img: a.querySelector("img")?.getAttribute("src") ?? null, svg: a.querySelector("svg") ? a.querySelector("svg").outerHTML : null })),
			images: [...f.querySelectorAll("img")].map((i) => ({ src: i.getAttribute("src"), alt: i.getAttribute("alt"), width: i.naturalWidth, height: i.naturalHeight })),
			buttons: [...f.querySelectorAll("button")].map((b) => b.textContent),
			inputs: [...f.querySelectorAll("input")].map((i) => ({ type: i.type, placeholder: i.placeholder, name: i.name })),
		};
	});
}

async function fontsInfo(page) {
	const inPage = await page.evaluate(() => {
		const faces = [];
		const sheets = [];
		for (const s of document.styleSheets) {
			let rules;
			try {
				rules = s.cssRules;
			} catch {
				sheets.push({ href: s.href, readable: false });
				continue;
			}
			sheets.push({ href: s.href, readable: true });
			for (const r of rules) if (r.constructor.name === "CSSFontFaceRule") faces.push({ sheet: s.href, css: r.cssText });
		}
		const loaded = [...document.fonts].map((f) => ({ family: f.family, weight: f.weight, style: f.style, status: f.status }));
		const links = [...document.querySelectorAll('link[href*="fonts.googleapis"], link[href*="font"]')].map((l) => l.href);
		return { faces, sheets, loaded, links };
	});
	return inPage;
}

async function download(url, dir, label) {
	try {
		const res = await fetch(url, { headers: { "user-agent": UA } });
		if (!res.ok) return { url, error: `HTTP ${res.status}` };
		const buf = Buffer.from(await res.arrayBuffer());
		const ct = res.headers.get("content-type") || "";
		const ext = ct.includes("svg") ? ".svg" : ct.includes("png") ? ".png" : ct.includes("webp") ? ".webp" : ct.includes("jpeg") ? ".jpg" : ct.includes("gif") ? ".gif" : ct.includes("woff2") ? ".woff2" : ct.includes("icon") ? ".ico" : extname(new URL(url).pathname) || ".bin";
		const file = join(dir, `${label}${ext}`);
		ensureDir(dir);
		writeFileSync(file, buf);
		return { url, file: file.slice(BASE.length + 1), content_type: ct, bytes: buf.length, sha256: sha256(buf) };
	} catch (e) {
		return { url, error: String(e.message) };
	}
}

export async function run() {
	if (!FORCE && existsSync(join(DIR, "styles.json"))) return log("design: cached");
	const { browser, ua } = await launch();
	const docs = new Map();
	for (const p of Object.values(PAGES)) {
		const h = rawHtml(p);
		if (h) docs.set(SITE + p, h);
	}
	const styles = {};
	let nav = null;
	let footer = null;
	let fonts = null;
	let vars = null;
	let heroBg = null;
	for (const width of [1440, 390]) {
		const ctx = await newContext(browser, ua, { width, height: width === 390 ? 844 : 900, docs });
		styles[width] = {};
		for (const [key, path] of Object.entries(PAGES)) {
			const page = await ctx.newPage();
			await page.goto(SITE + path, { waitUntil: "load", timeout: 90000 });
			await page.waitForTimeout(1500);
			await dismissPopups(page);
			await settle(page);
			const names = Object.keys(TARGETS).filter((n) => TARGETS[n][0] === key);
			Object.assign(styles[width], Object.fromEntries(Object.entries(await collect(page, names)).map(([n, v]) => [n, v && { page: path, ...v }])));
			if (width === 1440 && key === "home") {
				nav = await navVerbatim(page);
				footer = await footerVerbatim(page);
				fonts = await fontsInfo(page);
				vars = await themeVars(page);
				heroBg = await page.evaluate(() => {
					const s = document.querySelector("section");
					const img = s?.querySelector("picture img, img");
					return { img: img?.currentSrc || img?.getAttribute("src") || null, css_background: s ? getComputedStyle(s).backgroundImage : null, all_section_bg_images: [...document.querySelectorAll("section picture img")].map((i) => i.currentSrc || i.src) };
				});
			}
			await page.close();
		}
		await ctx.close();
	}
	await browser.close();

	// Google Fonts CSS (cross-origin, so read it from the network) and font files.
	const googleCss = [];
	const fontFiles = [];
	for (const href of [...new Set((fonts?.links || []).filter((l) => l.includes("fonts.googleapis.com")))]) {
		const res = await fetch(href, { headers: { "user-agent": ua } });
		const css = await res.text();
		googleCss.push({ href, css });
		for (const m of css.matchAll(/font-family:\s*'([^']+)'[\s\S]*?font-weight:\s*([^;]+);[\s\S]*?src:\s*url\(([^)]+)\)/g)) {
			fontFiles.push({ family: m[1], weight: m[2].trim(), url: m[3] });
		}
	}
	const OFL = new Set(["Inter", "Space Grotesk"]);
	const downloaded = [];
	const seenFont = new Set();
	for (const f of fontFiles) {
		if (!OFL.has(f.family) || seenFont.has(f.url)) continue;
		seenFont.add(f.url);
		downloaded.push({ ...f, ...(await download(f.url, join(DIR, "assets", "fonts"), `${f.family.replace(/\s+/g, "-")}-${f.weight.replace(/\s+/g, "_")}-${sha1(f.url).slice(0, 8)}`)) });
	}
	const otherFaces = (fonts?.faces || []).map((f) => ({ ...f, urls: [...f.css.matchAll(/url\("?([^")]+)"?\)/g)].map((m) => m[1]) }));

	// Assets: logos, favicon, hero background.
	const head = (await import("./extract.mjs")).extractHead((await import("cheerio")).load(rawHtml("/")));
	const assets = [];
	if (nav?.logo?.img) assets.push(await download(nav.logo.img, join(DIR, "assets"), "header-logo"));
	for (const [i, im] of (footer?.images || []).entries()) assets.push(await download(im.src, join(DIR, "assets"), `footer-image-${i + 1}`));
	for (const [i, ic] of head.icons.entries()) assets.push({ rel: ic.rel, ...(await download(new URL(ic.href, SITE).toString(), join(DIR, "assets"), `icon-${ic.rel.replace(/\W+/g, "-")}-${i + 1}`)) });
	if (heroBg?.img) assets.push(await download(heroBg.img, join(DIR, "assets"), "home-hero-background"));
	for (const [i, src] of (heroBg?.all_section_bg_images || []).entries()) if (src !== heroBg.img) assets.push(await download(src, join(DIR, "assets"), `home-section-${i + 1}-background`));
	const homeHtml = (await import("cheerio")).load(rawHtml("/"));
	const heroLogo = homeHtml("section img").filter((_, i) => /logo|Branding|Lamatic/i.test(homeHtml(i).attr("alt") + homeHtml(i).attr("src"))).first().attr("src");
	if (heroLogo) assets.push(await download(heroLogo, join(DIR, "assets"), "home-hero-labs-logo"));

	writeJson(join(DIR, "styles.json"), {
		captured_at: new Date().toISOString(),
		pages: PAGES,
		widths: [1440, 390],
		properties: PROPS,
		note: "null means the element was not found on that page at that width",
		elements: styles,
	});
	writeJson(join(DIR, "theme-variables.json"), vars);
	writeJson(join(DIR, "header-nav.json"), { captured_from: SITE + "/", width: 1440, verbatim: "labels, descriptions and hrefs copied exactly, typos included", ...nav });
	writeJson(join(DIR, "footer.json"), { captured_from: SITE + "/", width: 1440, ...footer });
	writeJson(join(DIR, "fonts.json"), {
		loaded_faces: fonts?.loaded,
		stylesheet_links: fonts?.links,
		google_fonts_css: googleCss,
		inline_font_face_rules: otherFaces,
		self_hosting: {
			downloaded,
			license_basis: "Inter and Space Grotesk are SIL Open Font License 1.1 (Google Fonts), which permits self-hosting. Other faces were not downloaded.",
			not_downloaded: otherFaces.filter((f) => !/Inter|Space Grotesk/.test(f.css)).map((f) => ({ css: f.css.slice(0, 300), reason: "license unknown (e.g. 'Helvetica Neue Condensed Black' served from db.onlinewebfonts.com); do not self-host without a licence" })),
		},
	});
	writeJson(join(DIR, "assets.json"), { hero_background: heroBg, assets });
	log(`design: ${Object.keys(TARGETS).length} elements x 2 widths, ${downloaded.length} font files, ${assets.length} assets`);
}

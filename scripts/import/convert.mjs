// beehiiv free_web_content HTML -> EmDash Portable Text.
//
// beehiiv renders the article body as #content-blocks with one <div> per block.
// Shapes seen across all 260 published posts (Nov 2026):
//   div > p | h1-h6 | ul | ol | pre>code | table      text, headings, lists, code, tables
//   div#anchor > hN                                     heading with an anchor id (TOC links)
//   div > div > img (+ div > small caption)             image, optionally captioned
//   div > div > [div ❝, div p, div small]               pull quote (+ citation)
//   div > div > [div p, div small]                      callout (title paragraph + small note)
//   div.generic-embed--root > a ...                     link card
//   div > ... iframe[src*=youtube]                      YouTube
//   div > iframe                                        other iframe embed
//   div > a > button                                    button
//   div#subscriber-break, div#paywall, empty divs       dropped (beehiiv chrome)
// Anything else becomes an htmlBlock and is reported, so nothing is silently lost.
//
// Images are not uploaded here: every image gets a placeholder `asset._ref` of
// "pending:<url>" and the caller swaps in media IDs (see import.mjs).
import * as cheerio from "cheerio";

let keySeq = 0;
const key = () => `k${(++keySeq).toString(36)}${Math.random().toString(36).slice(2, 7)}`;

/** beehiiv serves resized copies through /cdn-cgi/image/<options>/; drop that segment for the original. */
export function originalImageUrl(src) {
	if (!src) return src;
	return src.replace(/\/cdn-cgi\/image\/[^/]+\//, "/");
}

// ---- inline -------------------------------------------------------------

const MARK_FOR_TAG = { b: "strong", strong: "strong", i: "em", em: "em", code: "code", u: "underline", s: "strike-through", del: "strike-through", mark: "highlight", sup: "sup", sub: "sub" };

/** Convert the inline children of an element into spans + markDefs. */
function inlineToSpans($, el) {
	const spans = [];
	const markDefs = [];
	const linkKeys = new Map();

	const walk = (node, marks) => {
		if (node.type === "text") {
			const text = node.data.replace(/\s+/g, " ");
			if (text) spans.push({ _type: "span", _key: key(), text, marks: [...marks] });
			return;
		}
		if (node.type !== "tag") return;
		const tag = node.tagName.toLowerCase();
		if (tag === "br") {
			spans.push({ _type: "span", _key: key(), text: "\n", marks: [...marks] });
			return;
		}
		if (tag === "img" || tag === "svg" || tag === "style" || tag === "script") return;
		let next = marks;
		if (tag === "a") {
			const href = $(node).attr("href");
			if (href) {
				let k = linkKeys.get(href);
				if (!k) {
					k = key();
					linkKeys.set(href, k);
					const def = { _type: "link", _key: k, href };
					if ($(node).attr("target") === "_blank") def.blank = true;
					markDefs.push(def);
				}
				next = [...marks, k];
			}
		} else if (MARK_FOR_TAG[tag]) {
			next = [...marks, MARK_FOR_TAG[tag]];
		}
		for (const c of node.children ?? []) walk(c, next);
	};
	for (const c of el.children ?? []) walk(c, []);

	// Trim the outer whitespace beehiiv pads cells and paragraphs with, merge equal-mark neighbours.
	const merged = [];
	for (const s of spans) {
		const prev = merged.at(-1);
		if (prev && prev.marks.join() === s.marks.join()) prev.text += s.text;
		else merged.push(s);
	}
	if (merged.length) {
		merged[0].text = merged[0].text.replace(/^ +/, "");
		merged.at(-1).text = merged.at(-1).text.replace(/ +$/, "");
	}
	const out = merged.filter((s) => s.text !== "");
	return { children: out.length ? out : [{ _type: "span", _key: key(), text: "", marks: [] }], markDefs };
}

function textBlock($, el, style = "normal", extra = {}) {
	const { children, markDefs } = inlineToSpans($, el);
	return { _type: "block", _key: key(), style, markDefs, children, ...extra };
}

const plainText = ($, el) => $(el).text().replace(/\s+/g, " ").trim();

// ---- lists --------------------------------------------------------------

function listBlocks($, listEl, level = 1) {
	const out = [];
	const listItem = listEl.tagName.toLowerCase() === "ol" ? "number" : "bullet";
	$(listEl)
		.children("li")
		.each((_, li) => {
			// An li holds one or more <p>, possibly a nested list.
			const paras = $(li).children("p");
			const nested = $(li).children("ul,ol");
			if (paras.length) {
				paras.each((i, p) => {
					out.push(textBlock($, p, "normal", { listItem, level }));
				});
			} else {
				const clone = $(li).clone();
				clone.children("ul,ol").remove();
				out.push(textBlock($, clone[0], "normal", { listItem, level }));
			}
			nested.each((_, n) => out.push(...listBlocks($, n, level + 1)));
		});
	return out;
}

// ---- tables -------------------------------------------------------------

function tableBlock($, tableEl) {
	const tableMarkDefs = [];
	const rows = [];
	$(tableEl)
		.find("tr")
		.each((_, tr) => {
			const cells = [];
			$(tr)
				.children("th,td")
				.each((_, cell) => {
					// Cells hold one <p>; join several paragraphs with newlines.
					const parts = $(cell).children("p").length ? $(cell).children("p").toArray() : [cell];
					const content = [];
					const markDefs = [];
					parts.forEach((p, i) => {
						const r = inlineToSpans($, p);
						if (i > 0) content.push({ _type: "span", _key: key(), text: "\n", marks: [] });
						content.push(...r.children);
						markDefs.push(...r.markDefs);
					});
					const c = { _type: "tableCell", _key: key(), content, isHeader: cell.tagName.toLowerCase() === "th" };
					if (markDefs.length) c.markDefs = markDefs;
					const colspan = Number($(cell).attr("colspan") || 1);
					const rowspan = Number($(cell).attr("rowspan") || 1);
					if (colspan > 1) c.colspan = colspan;
					if (rowspan > 1) c.rowspan = rowspan;
					cells.push(c);
				});
			rows.push({ _type: "tableRow", _key: key(), cells });
		});
	const hasHeaderRow = rows[0]?.cells.length > 0 && rows[0].cells.every((c) => c.isHeader);
	const block = { _type: "table", _key: key(), rows, hasHeaderRow };
	if (tableMarkDefs.length) block.markDefs = tableMarkDefs;
	return block;
}

// ---- block dispatch -----------------------------------------------------

const HEADING = /^h[1-6]$/;

function youtubeId(src) {
	const m = String(src).match(/(?:youtube\.com\/embed\/|youtube\.com\/watch\?v=|youtu\.be\/)([A-Za-z0-9_-]{11})/);
	return m?.[1] ?? null;
}

/**
 * @returns {{ blocks: object[], images: string[], unknown: string[], dropped: string[] }}
 */
export function convertPost(html) {
	const $ = cheerio.load(html);
	const root = $("#content-blocks");
	const blocks = [];
	const images = [];
	const unknown = [];
	const dropped = [];

	const imageBlock = (img, caption) => {
		const src = originalImageUrl($(img).attr("src"));
		if (!src) return null;
		images.push(src);
		const b = { _type: "image", _key: key(), asset: { _ref: `pending:${src}`, url: src }, alt: $(img).attr("alt") || "" };
		if (caption) b.caption = caption;
		const w = Number($(img).attr("width"));
		const h = Number($(img).attr("height"));
		if (w) b.width = w;
		if (h) b.height = h;
		const link = $(img).closest("a").attr("href");
		if (link) b.link = { href: link, blank: true };
		return b;
	};

	root.children().each((_, el) => {
		const tag = el.tagName.toLowerCase();
		if (tag === "style" || tag === "script") return;
		const $el = $(el);
		const id = $el.attr("id");
		const cls = $el.attr("class") || "";
		const html1 = $.html(el);

		if (id === "subscriber-break" || id === "paywall") return dropped.push(id);
		if (!$el.children().length && !plainText($, el)) return dropped.push("empty");

		// Link card
		if (cls.includes("generic-embed--root")) {
			const a = $el.find("a").first();
			const img = $el.find(".generic-embed--image img").first();
			const imageUrl = img.attr("src") ? originalImageUrl(img.attr("src")) : undefined;
			if (imageUrl) images.push(imageUrl);
			blocks.push({
				_type: "linkCard",
				_key: key(),
				url: a.attr("href") || "",
				title: plainText($, $el.find(".generic-embed--title")[0] ?? []),
				description: plainText($, $el.find(".generic-embed--description")[0] ?? []),
				domain: plainText($, $el.find(".generic-embed--link")[0] ?? []),
				...(imageUrl ? { image: { _ref: `pending:${imageUrl}`, url: imageUrl } } : {}),
				reversed: $el.find(".generic-embed--wrapper-reverse").length > 0,
			});
			return;
		}

		// Iframes: YouTube -> embed, anything else -> iframe
		const iframe = $el.find("iframe").first();
		if (iframe.length) {
			const src = iframe.attr("src") || "";
			const yt = youtubeId(src);
			if (yt) blocks.push({ _type: "embed", _key: key(), url: `https://www.youtube.com/watch?v=${yt}`, provider: "youtube", videoId: yt });
			else {
				const b = { _type: "iframe", _key: key(), src, allowFullscreen: iframe.attr("allowfullscreen") !== undefined };
				const h = Number(iframe.attr("height"));
				if (h) b.height = h;
				blocks.push(b);
			}
			return;
		}

		// Button
		const button = $el.find("button").first();
		if (button.length) {
			blocks.push({ _type: "button", _key: key(), text: plainText($, button[0]), url: button.closest("a").attr("href") || undefined });
			return;
		}

		const first = $el.children().first();
		const firstTag = first[0]?.tagName?.toLowerCase();

		if (HEADING.test(firstTag) && $el.children().length === 1) {
			blocks.push(textBlock($, first[0], firstTag, id ? { anchor: id } : {}));
			return;
		}
		if (firstTag === "p" && $el.children().length === 1) return blocks.push(textBlock($, first[0], "normal"));
		if ((firstTag === "ul" || firstTag === "ol") && $el.children().length === 1) return blocks.push(...listBlocks($, first[0]));
		if (firstTag === "pre") {
			const code = first.find("code");
			const language = (code.attr("class") || "").match(/language-([\w-]+)/)?.[1];
			blocks.push({ _type: "code", _key: key(), code: (code.length ? code : first).text(), ...(language ? { language } : {}) });
			return;
		}
		if (firstTag === "table") return blocks.push(tableBlock($, first[0]));

		if (firstTag === "div") {
			const inner = first.children().toArray();
			const innerTags = inner.map((n) => n.tagName?.toLowerCase());
			// Image with optional caption
			if (innerTags[0] === "img") {
				const caption = inner[1] ? plainText($, inner[1]) : "";
				const b = imageBlock(inner[0], caption);
				if (b) blocks.push(b);
				return;
			}
			if (!inner.length) return dropped.push("empty");
			// Pull quote: [div ❝, div body, div small]
			if (innerTags.every((t) => t === "div") && plainText($, inner[0]) === "❝") {
				const text = $(inner[1]).find("p").toArray().map((p) => plainText($, p)).join("\n") || plainText($, inner[1]);
				const citation = inner[2] ? plainText($, inner[2]) : "";
				blocks.push({ _type: "pullquote", _key: key(), text, ...(citation ? { citation } : {}) });
				return;
			}
			// Callout: [div with paragraphs, div small]
			if (innerTags.every((t) => t === "div") && inner.length === 2 && $(inner[1]).children("small").length) {
				const body = $(inner[0]).children("p").toArray().map((p) => textBlock($, p));
				const smallEl = $(inner[1]).children("small")[0];
				const notePs = $(smallEl).children("p").toArray();
				const note = notePs.length ? notePs.map((p) => textBlock($, p)) : plainText($, smallEl) ? [textBlock($, smallEl)] : [];
				blocks.push({ _type: "callout", _key: key(), body, note });
				return;
			}
			// h6 eyebrow + heading groups (e.g. launch-week posts): flatten their headings/paragraphs.
			if (innerTags.some((t) => HEADING.test(t) || t === "p")) {
				for (const n of inner) {
					const t = n.tagName?.toLowerCase();
					if (HEADING.test(t)) blocks.push(textBlock($, n, t));
					else if (t === "p") blocks.push(textBlock($, n));
				}
				return;
			}
		}

		// Styled beehiiv "section" containers (background/border boxes in older posts) keep
		// their markup as an htmlBlock so they look the same; their images are re-hosted
		// by the importer, which rewrites every collected URL inside `html`.
		$el.find("img").each((_, img) => {
			const src = $(img).attr("src");
			if (src) {
				const orig = originalImageUrl(src);
				images.push(orig);
				$(img).attr("src", orig);
			}
		});
		unknown.push(html1.slice(0, 200));
		blocks.push({ _type: "htmlBlock", _key: key(), html: $.html(el) });
	});

	return { blocks, images: [...new Set(images)], unknown, dropped };
}

/** Byline and hero data from beehiiv's web header (authors with slugs and avatars). */
export function parseHeader(html) {
	const $ = cheerio.load(html);
	const header = $("#web-header");
	const authors = [];
	header.find('a[href*="/authors/"]').each((_, a) => {
		const href = $(a).attr("href");
		const slug = href.split("/authors/")[1]?.replace(/[/?#].*$/, "");
		if (slug && !authors.find((x) => x.slug === slug)) authors.push({ slug, name: plainText($, a) });
	});
	const avatars = header
		.find('img[alt="Author"]')
		.toArray()
		.map((i) => originalImageUrl($(i).attr("src")));
	authors.forEach((a, i) => {
		if (avatars[i]) a.avatar = avatars[i];
	});
	return { authors };
}

/** Portable Text -> plain text (for read time and the content check). */
export function ptToText(blocks) {
	const out = [];
	for (const b of blocks) {
		if (b._type === "block") out.push(b.children.map((c) => c.text).join(""));
		else if (b._type === "pullquote") out.push(b.text, b.citation ?? "");
		else if (b._type === "callout") out.push(ptToText(b.body), ptToText(b.note));
		else if (b._type === "table") for (const r of b.rows) out.push(r.cells.map((c) => c.content.map((s) => s.text).join("")).join(" "));
		else if (b._type === "code") out.push(b.code);
		else if (b._type === "image" && b.caption) out.push(b.caption);
		else if (b._type === "linkCard") out.push(b.title, b.description, b.domain);
		else if (b._type === "button") out.push(b.text);
	}
	return out.filter(Boolean).join("\n");
}

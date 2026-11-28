// C9 Technical SEO: JSON-LD parses on every sampled page; the sitemap lists every
// published post and nothing that 404s; robots.txt points at the sitemap; the RSS
// feed is well-formed with items; noindex is present on staging and absent on
// production after Go live. Threshold: 0 errors.
import * as cheerio from "cheerio";
import { canonicalPath, urlsForProfile } from "../lib/baseline.mjs";

export const id = "C9";
export const title = "Technical SEO";
export const meaning = "Search engines would get a broken sitemap, feed or structured data, or staging could be indexed (or production hidden).";

export async function run({ root, target, profile, fetch }) {
	const urls = await urlsForProfile(root, profile);
	if (!urls) return { skipped: "baseline/urls.json missing" };
	const failures = [];
	let total = 0;
	const check = (id, ok, detail) => {
		total++;
		if (!ok) failures.push({ id, diffId: id, detail });
	};

	// robots.txt
	const robots = await (await fetch(`${target}/robots.txt`)).text();
	const sitemapLine = robots.match(/^sitemap:\s*(\S+)/im)?.[1];
	check("robots.txt", !!sitemapLine, "robots.txt has no Sitemap line");

	// sitemap (index or urlset)
	const sitemapUrls = new Set();
	const readSitemap = async (u, depth = 0) => {
		const res = await fetch(u.replace(/^https?:\/\/[^/]+/, target));
		const xml = await res.text();
		const $ = cheerio.load(xml, { xmlMode: true });
		if ($("sitemapindex").length && depth < 2) for (const loc of $("sitemap > loc").toArray()) await readSitemap($(loc).text().trim(), depth + 1);
		else $("url > loc").each((_, l) => sitemapUrls.add(canonicalPath(new URL($(l).text().trim()).pathname)));
	};
	await readSitemap(sitemapLine ?? `${target}/sitemap.xml`);
	const livePosts = urls.filter((u) => u.kind === "post" && u.status === 200).map((u) => canonicalPath(u.pathname));
	for (const p of new Set(livePosts)) check(`sitemap:${p}`, sitemapUrls.has(p), `published post ${p} missing from the sitemap`);
	const known404 = new Set(urls.filter((u) => u.status === 404).map((u) => canonicalPath(u.pathname)));
	for (const p of sitemapUrls) if (known404.has(p)) check(`sitemap-extra:${p}`, false, `sitemap lists ${p}, which is a 404`);

	// RSS
	const rssRes = await fetch(`${target}/rss.xml`);
	const rss = await rssRes.text();
	const $rss = cheerio.load(rss, { xmlMode: true });
	check("rss", rssRes.status === 200 && $rss("rss > channel > item").length > 0, `RSS status ${rssRes.status}, ${$rss("item").length} items`);

	// Per page: JSON-LD parses, robots meta matches the environment.
	const sample = [...new Set(urls.filter((u) => u.status === 200 && u.kind !== "external").map((u) => canonicalPath(u.pathname) + u.search))].slice(0, profile === "fixture" ? 60 : 400);
	for (const path of sample) {
		const res = await fetch(`${target}${path}`);
		if (res.status !== 200) continue;
		const $ = cheerio.load(await res.text());
		$('script[type="application/ld+json"]').each((i, s) => {
			let ok = true;
			try {
				JSON.parse($(s).text());
			} catch {
				ok = false;
			}
			check(`jsonld:${path}#${i}`, ok, "JSON-LD does not parse");
		});
		const robotsMeta = ($('meta[name="robots"]').attr("content") || "").toLowerCase();
		if (profile === "production") check(`noindex:${path}`, !robotsMeta.includes("noindex"), "noindex present on production");
		else check(`noindex:${path}`, robotsMeta.includes("noindex"), "staging page missing noindex");
	}
	return { total, passed: total - failures.length, failures };
}

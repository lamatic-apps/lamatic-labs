// Read-only access to the frozen baseline for checks. Tolerates small format
// differences so a check fails on content, not on a renamed key.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const readJson = (f) => JSON.parse(readFileSync(f, "utf8"));

export function loadUrls(root) {
	const f = resolve(root, "baseline/urls.json");
	if (!existsSync(f)) return null;
	const raw = readJson(f);
	const list = Array.isArray(raw) ? raw : (raw.urls ?? []);
	return list.map((u) => {
		const url = new URL(u.url ?? `https://labs.lamatic.ai${u.path}`);
		return {
			...u,
			path: u.path ?? url.pathname + url.search,
			pathname: url.pathname,
			search: url.search,
			kind: u.kind ?? "other",
			status: u.status ?? u.final_status ?? null,
		};
	});
}

/** Every per-URL record under baseline/pages/<kind>/. */
export function loadPages(root, kind) {
	const dir = resolve(root, "baseline/pages", kind);
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.filter((f) => f.endsWith(".json"))
		.map((f) => ({ file: `baseline/pages/${kind}/${f}`, ...readJson(resolve(dir, f)) }));
}

export function loadJson(root, rel) {
	const f = resolve(root, "baseline", rel);
	return existsSync(f) ? readJson(f) : null;
}

/** Canonical form of a path on the new site: no trailing slash except the root. */
export const canonicalPath = (p) => (p.length > 1 ? p.replace(/\/+$/, "") : p) || "/";

/** URLs a profile covers: "fixture" limits posts to the fixture slugs. */
export async function urlsForProfile(root, profile) {
	const urls = loadUrls(root);
	if (!urls) return null;
	if (profile !== "fixture") return urls;
	const { FIXTURE_SLUGS } = await import("../../import/fixture.mjs");
	return urls.filter((u) => u.kind !== "post" || FIXTURE_SLUGS.some((s) => u.pathname === `/p/${s}` || u.pathname === `/p/${s}/`));
}

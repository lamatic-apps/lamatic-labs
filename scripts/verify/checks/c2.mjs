// C2 Redirect hygiene: follow every redirect the site issues for baseline URLs and
// their twins. No chains longer than one hop, no loops, no 302/307, query strings
// preserved. Threshold: 0 violations.
import { canonicalPath, urlsForProfile } from "../lib/baseline.mjs";

export const id = "C2";
export const title = "Redirect hygiene";
export const meaning = "Some redirects are temporary, chained or drop query strings, which leaks search ranking or breaks paginated links.";

export async function run({ root, target, profile, fetch }) {
	const urls = await urlsForProfile(root, profile);
	if (!urls) return { skipped: "baseline/urls.json missing" };
	const starts = new Set();
	for (const u of urls) {
		if (u.kind === "external") continue;
		starts.add(canonicalPath(u.pathname) + u.search);
		if (u.pathname !== "/") starts.add(`${canonicalPath(u.pathname)}/${u.search}`);
		// A query on a slash twin must survive the redirect.
		if (u.pathname !== "/" && !u.search) starts.add(`${canonicalPath(u.pathname)}/?utm_source=verify`);
	}

	const failures = [];
	let total = 0;
	let passed = 0;
	for (const start of starts) {
		const hops = [];
		let url = `${target}${start}`;
		let res = await fetch(url);
		while ([301, 302, 303, 307, 308].includes(res.status) && hops.length < 6) {
			const next = new URL(res.headers.get("location"), url).href;
			hops.push({ from: url, to: next, status: res.status });
			if (hops.some((h, i) => i < hops.length - 1 && h.from === next)) break;
			url = next;
			res = await fetch(url);
		}
		if (!hops.length) continue;
		total++;
		const problems = [];
		if (hops.length > 1) problems.push(`${hops.length}-hop chain`);
		if (hops.some((h) => h.status !== 301 && h.status !== 308)) problems.push(`non-permanent ${hops.map((h) => h.status).join("→")}`);
		const startQuery = new URL(`${target}${start}`).search;
		if (startQuery && new URL(hops.at(-1).to).search !== startQuery) problems.push("query string dropped");
		if (new URL(hops.at(-1).to).origin !== new URL(target).origin) problems.push(`leaves the site (${new URL(hops.at(-1).to).origin})`);
		if (problems.length) failures.push({ id: start, diffId: start, detail: problems.join("; "), evidence: hops.map((h) => `${h.status} ${h.to}`).join(" | ") });
		else passed++;
	}
	return { total, passed, failures };
}

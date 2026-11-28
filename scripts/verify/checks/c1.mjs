// C1 URL parity: every baseline URL, its trailing-slash twin and its ?page=N
// variants end at 200 on the same path, or after exactly one 301 to the canonical
// path. URLs that were 404 on beehiiv must still be 404. Threshold: 100%.
import { canonicalPath, urlsForProfile } from "../lib/baseline.mjs";

export const id = "C1";
export const title = "URL parity";
export const meaning = "Some old labs.lamatic.ai addresses would break or land somewhere else after the switch, losing search traffic and links.";

export async function run({ root, target, profile, fetch }) {
	const urls = await urlsForProfile(root, profile);
	if (!urls) return { skipped: "baseline/urls.json missing" };
	const seen = new Set();
	const probes = [];
	for (const u of urls) {
		if (u.kind === "external") continue;
		const canonical = canonicalPath(u.pathname) + u.search;
		const variants = [canonical];
		if (u.pathname !== "/") variants.push(`${canonicalPath(u.pathname)}/${u.search}`);
		for (const v of variants) {
			if (seen.has(v)) continue;
			seen.add(v);
			probes.push({ path: v, canonical, expect404: u.status === 404 });
		}
	}

	const failures = [];
	let passed = 0;
	for (const p of probes) {
		const res = await fetch(`${target}${p.path}`);
		let ok;
		let detail;
		if (p.expect404) {
			ok = res.status === 404 || (res.status === 301 && new URL(res.headers.get("location"), target).pathname === canonicalPath(p.canonical.split("?")[0]));
			detail = `expected 404 (as on beehiiv), got ${res.status}`;
		} else if (res.status === 200) {
			ok = p.path === p.canonical;
			detail = `200 on the non-canonical form ${p.path}; expected one 301 to ${p.canonical}`;
		} else if (res.status === 301) {
			const loc = new URL(res.headers.get("location"), target);
			const next = await fetch(loc.href);
			ok = loc.pathname + loc.search === p.canonical && next.status === 200;
			detail = `301 to ${loc.pathname}${loc.search} then ${next.status}; expected ${p.canonical} then 200`;
		} else {
			ok = false;
			detail = `HTTP ${res.status}`;
		}
		if (ok) passed++;
		else failures.push({ id: p.path, diffId: p.path, detail });
	}
	return { total: probes.length, passed, failures };
}

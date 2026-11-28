// Step "audience": subscriber counts and salted hashes. Raw addresses are never written or logged:
// each email is lowercased, trimmed, HMAC-SHA256'd with AUDIENCE_HASH_SALT in memory, then dropped.
import { createHmac } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { BASE, FORCE, env, log, readJson, writeJson } from "../lib/common.mjs";
import { bh, pubId } from "../lib/beehiiv.mjs";

const inc = (o, k) => {
	const key = k === null || k === undefined || k === "" ? "(none)" : String(k);
	o[key] = (o[key] || 0) + 1;
};
const sortObj = (o) => Object.fromEntries(Object.entries(o).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])));

export async function run() {
	const out = join(BASE, "audience.json");
	if (!FORCE && existsSync(out)) return log("audience: cached");
	const salt = env.AUDIENCE_HASH_SALT;
	if (!salt || salt.length < 16) throw new Error("AUDIENCE_HASH_SALT missing or too short");
	const P = `/publications/${pubId()}`;
	const by = { status: {}, tier: {}, premium_tier_names: {}, utm_source: {}, utm_medium: {}, utm_channel: {}, referring_site_host: {}, created_month: {} };
	const cf = {}; // name -> {non_empty, distinct:Set}
	const hashes = [];
	let cursor;
	let pages = 0;
	for (;;) {
		const res = await bh(`${P}/subscriptions`, { limit: 100, expand: "custom_fields", ...(cursor ? { cursor } : {}) });
		for (const s of res.data ?? []) {
			const email = String(s.email ?? "").trim().toLowerCase();
			const hash = createHmac("sha256", salt).update(email).digest("hex");
			hashes.push({ h: hash, status: s.status, tier: s.subscription_tier ?? null });
			inc(by.status, s.status);
			inc(by.tier, s.subscription_tier);
			inc(by.premium_tier_names, (s.subscription_premium_tier_names ?? []).join("|"));
			inc(by.utm_source, s.utm_source);
			inc(by.utm_medium, s.utm_medium);
			inc(by.utm_channel, s.utm_channel);
			let host = null;
			try {
				host = s.referring_site ? new URL(/^https?:/.test(s.referring_site) ? s.referring_site : "https://" + s.referring_site).host : null;
			} catch {
				host = "(unparseable)";
			}
			inc(by.referring_site_host, host);
			inc(by.created_month, s.created ? new Date(s.created * 1000).toISOString().slice(0, 7) : null);
			for (const f of s.custom_fields ?? []) {
				const c = (cf[f.name] ??= { kind: f.kind ?? null, present: 0, non_empty: 0, distinct: new Set() });
				c.present++;
				if (f.value !== null && f.value !== undefined && f.value !== "") {
					c.non_empty++;
					c.distinct.add(createHmac("sha256", salt).update(String(f.value)).digest("hex"));
				}
			}
		}
		pages++;
		if (pages % 10 === 0) log(`audience: ${hashes.length} subscriptions`);
		if (!res.has_more || !res.next_cursor) break;
		cursor = res.next_cursor;
	}
	hashes.sort((a, b) => a.h.localeCompare(b.h));
	const pub = readJson(join(BASE, "api", "publication.json"), {});
	const mcp = readJson(join(BASE, "sources", "mcp-audience.json"), {});
	const segments = readJson(join(BASE, "api", "segments.json"), []);
	writeJson(out, {
		captured_at: new Date().toISOString(),
		source: "GET /v2/publications/{id}/subscriptions?expand=custom_fields (cursor pagination, limit 100)",
		hashing: "hex(HMAC-SHA256(key=AUDIENCE_HASH_SALT, message=lowercase(trim(email)))); custom-field distinct counts use the same HMAC over the value",
		total: hashes.length,
		publication_stats: pub.stats ?? null,
		counts: Object.fromEntries(Object.entries(by).map(([k, v]) => [k, sortObj(v)])),
		custom_fields: {
			inventory: mcp.custom_fields ?? null,
			usage: Object.fromEntries(Object.entries(cf).map(([k, v]) => [k, { kind: v.kind, present: v.present, non_empty: v.non_empty, distinct_values: v.distinct.size }])),
		},
		properties_on_subscription: ["id", "email", "status", "created", "subscription_tier", "subscription_premium_tier_names", "utm_source", "utm_medium", "utm_channel", "utm_campaign", "utm_term", "utm_content", "referring_site", "referral_code", "stripe_customer_id", "custom_fields"],
		segments: Array.isArray(segments) ? segments.map((s) => ({ id: s.id, name: s.name, type: s.type, status: s.status, active: s.active, total_results: s.total_results, last_calculated: s.last_calculated })) : segments,
		suppressions: mcp.suppressions ?? { total: null, note: "not obtainable" },
		hashes,
	});
	log(`audience: ${hashes.length} subscriptions hashed; by status ${JSON.stringify(by.status)}`);
}

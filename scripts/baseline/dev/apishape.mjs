import { bh, pubId } from "../lib/beehiiv.mjs";
const P = `/publications/${pubId()}`;
const shape = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Array.isArray(v) ? `array(${v.length})` : v && typeof v === "object" ? "object" : typeof v === "string" ? "string" : v]));
const posts = await bh(`${P}/posts`, { limit: 2, status: "confirmed", expand: "free_email_content", order_by: "publish_date", direction: "desc" });
console.log("posts top", shape(posts)); console.log("post keys", Object.keys(posts.data[0]), "platform", posts.data[0].platform, "content keys", Object.keys(posts.data[0].content||{}));
const subs = await bh(`${P}/subscriptions`, { limit: 2 });
console.log("subs top", shape(subs)); console.log("sub keys", Object.keys(subs.data[0]), "status", subs.data[0].status, "tier", subs.data[0].subscription_tier, "cf", (subs.data[0].custom_fields||[]).map(c=>c.name));
const subs2 = await bh(`${P}/subscriptions`, { limit: 2, expand: "custom_fields" });
console.log("sub keys expanded", Object.keys(subs2.data[0]), (subs2.data[0].custom_fields||[]).map(c=>c.name+':'+c.kind));
for (const ep of ["/tiers", "/custom_fields", "/segments", "/automations", "/authors", "/content_tags", "/post_templates"]) {
  try { const r = await bh(P + ep, { limit: 100 }); console.log(ep, shape(r), r.data && r.data[0] ? Object.keys(r.data[0]) : ""); } catch (e) { console.log(ep, "ERR", e.status); }
}
const pub = await bh(P, { expand: "stats" }); console.log("pub", Object.keys(pub.data), JSON.stringify(pub.data.stats||{}));

#!/usr/bin/env node
// Bring an existing EmDash database (staging) in line with seed/seed.json.
// seed.json only bootstraps EMPTY databases, so this script applies the same
// schema to a live one. Additive only: it creates missing fields, terms and menus
// and updates collection settings. It never deletes or retypes a field; a
// mismatch is reported and stops the run (that change needs a human gate).
//
//   node scripts/schema/sync.mjs            dry run: print the plan
//   node scripts/schema/sync.mjs --apply    apply it
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { emdashClient } from "../lib/emdash-api.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const seed = JSON.parse(readFileSync(resolve(ROOT, "seed/seed.json"), "utf8"));
const apply = process.argv.includes("--apply");
const api = emdashClient();

const plan = [];
const blockers = [];
const COLLECTION_KEYS = ["label", "labelSingular", "urlPattern", "supports", "commentsEnabled"];

const existing = new Map((await api.get("/schema/collections")).items.map((c) => [c.slug, c]));

for (const col of seed.collections) {
	const cur = existing.get(col.slug);
	if (!cur) {
		blockers.push(`collection "${col.slug}" is missing; create it in the admin or with emdash schema create`);
		continue;
	}
	const update = {};
	for (const k of COLLECTION_KEYS) {
		if (col[k] === undefined) continue;
		const same = JSON.stringify(k === "supports" ? [...(cur[k] ?? [])].sort() : cur[k]) ===
			JSON.stringify(k === "supports" ? [...col[k]].sort() : col[k]);
		if (!same) update[k] = col[k];
	}
	if (Object.keys(update).length) plan.push({ what: `update collection ${col.slug}: ${JSON.stringify(update)}`, run: () => api.put(`/schema/collections/${col.slug}`, update) });

	const fieldsData = await api.get(`/schema/collections/${col.slug}/fields`);
	const fields = new Map((fieldsData.items ?? fieldsData.fields ?? fieldsData).map((f) => [f.slug, f]));
	for (const f of col.fields) {
		const curF = fields.get(f.slug);
		if (!curF) {
			const body = { slug: f.slug, label: f.label, type: f.type };
			if (f.required) body.required = true;
			if (f.validation) body.validation = f.validation;
			if (f.searchable) body.searchable = true;
			plan.push({ what: `add field ${col.slug}.${f.slug} (${f.type})`, run: () => api.post(`/schema/collections/${col.slug}/fields`, body) });
		} else if (curF.type !== f.type) {
			blockers.push(`field ${col.slug}.${f.slug} is ${curF.type} on the site but ${f.type} in seed.json (retyping needs a human gate)`);
		}
	}
}

for (const tax of seed.taxonomies ?? []) {
	let terms;
	try {
		terms = await api.get(`/taxonomies/${tax.name}/terms`);
	} catch (e) {
		blockers.push(`taxonomy "${tax.name}" is missing on the site (${e.message})`);
		continue;
	}
	const have = new Set((terms.terms ?? terms.items ?? terms).map((t) => t.slug));
	for (const t of tax.terms ?? []) {
		if (!have.has(t.slug)) plan.push({ what: `add ${tax.name} term ${t.slug}`, run: () => api.post(`/taxonomies/${tax.name}/terms`, { slug: t.slug, label: t.label }) });
	}
}

const menus = await api.get("/menus");
const menuNames = new Set((menus.items ?? menus.menus ?? menus).map((m) => m.name));
for (const m of seed.menus ?? []) {
	if (!menuNames.has(m.name)) plan.push({ what: `create menu ${m.name}`, run: () => api.post("/menus", { name: m.name, label: m.label }) });
}

console.log(`Schema sync against ${api.base} (${apply ? "APPLY" : "dry run"})`);
for (const b of blockers) console.log(`BLOCKED  ${b}`);
if (!plan.length) console.log("No changes needed.");
for (const step of plan) {
	if (!apply) {
		console.log(`PLAN     ${step.what}`);
		continue;
	}
	await step.run();
	console.log(`DONE     ${step.what}`);
}
if (blockers.length) process.exitCode = 1;

#!/usr/bin/env node
// Verification harness: runs checks C1-C16 against a target and writes
// reports/<timestamp>/summary.md for a reviewer who does not read code.
//
//   node scripts/verify/run.mjs                              all checks, staging
//   node scripts/verify/run.mjs --checks=C1,C2,C9            some checks
//   node scripts/verify/run.mjs --profile=fixture            only the fixture's URLs
//   node scripts/verify/run.mjs --target=https://labs.lamatic.ai --profile=production
//
// Loop policy (PLAN.md): a failed check is re-run once before it counts; a check
// that flips between runs is reported as flaky. Thresholds and the baseline are
// never loosened here.
import { existsSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { loadEnv } from "../lib/env.mjs";
import { classify, politeFetcher, readAllowedDiffs, writeReport } from "./lib/harness.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const env = loadEnv(ROOT);
const args = Object.fromEntries(process.argv.slice(2).map((a) => { const [k, v] = a.replace(/^--/, "").split("="); return [k, v ?? true]; }));
const target = String(args.target ?? env.EMDASH_SITE_URL ?? "").replace(/\/$/, "");
const profile = String(args.profile ?? "staging");
if (!target) throw new Error("No target: pass --target or set EMDASH_SITE_URL");

const checksDir = resolve(import.meta.dirname, "checks");
const available = existsSync(checksDir) ? readdirSync(checksDir).filter((f) => /^c\d+\.mjs$/.test(f)).sort((a, b) => parseInt(a.slice(1)) - parseInt(b.slice(1))) : [];
const wanted = args.checks ? String(args.checks).toUpperCase().split(",") : null;
const diffs = readAllowedDiffs(resolve(import.meta.dirname, "allowed-diffs.yaml"));

const ctx = { root: ROOT, env, target, profile, args, fetch: politeFetcher({ rps: Number(args.rps ?? 4) }) };
const results = [];
for (const file of available) {
	const mod = await import(pathToFileURL(resolve(checksDir, file)).href);
	if (wanted && !wanted.includes(mod.id)) continue;
	process.stdout.write(`${mod.id} ${mod.title} ... `);
	let out = await mod.run(ctx);
	if (!out.skipped && out.failures.length && !args["no-rerun"]) {
		const again = await mod.run(ctx);
		const ids = (o) => o.failures.map((f) => f.id).sort().join("|");
		if (ids(again) !== ids(out)) out = { ...again, flaky: true };
	}
	const failures = classify(mod.id, out.failures, diffs);
	const res = { id: mod.id, title: mod.title, meaning: mod.meaning, total: out.total ?? 0, passed: out.passed ?? 0, skipped: out.skipped ?? null, flaky: !!out.flaky, failures };
	results.push(res);
	const failing = failures.filter((f) => f.state === "fail").length;
	console.log(res.skipped ? `skipped (${res.skipped})` : `${res.passed}/${res.total}${failing ? `, ${failing} failing` : ""}${res.flaky ? " (flaky)" : ""}`);
}

const dir = writeReport(ROOT, { target, profile, results });
console.log(`\nReport: ${dir}/summary.md`);
if (results.some((r) => r.failures.some((f) => f.state === "fail"))) process.exitCode = 1;

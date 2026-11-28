// Shared pieces of the verification harness: the allowed-diffs register, a polite
// fetcher, and the report writer. Checks live in scripts/verify/checks/cNN.mjs and
// export { id, title, meaning, run(ctx) }.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

/** Minimal reader for allowed-diffs.yaml: a list of flat `key: value` maps. */
export function readAllowedDiffs(file) {
	const entries = [];
	let cur = null;
	for (const raw of readFileSync(file, "utf8").split(/\r?\n/)) {
		if (/^\s*#/.test(raw) || !raw.trim()) continue;
		const m = raw.match(/^(\s*)(- )?([A-Za-z_]+):\s*(.*)$/);
		if (!m) continue;
		if (m[2]) {
			cur = {};
			entries.push(cur);
		}
		let v = m[4].trim();
		if (/^'.*'$/.test(v)) v = v.slice(1, -1).replace(/''/g, "'");
		else if (/^".*"$/.test(v)) v = v.slice(1, -1);
		if (cur) cur[m[3]] = v;
	}
	return entries.map((e) => ({ ...e, approved: !!e.approved_by && !/^pending/i.test(e.approved_by) }));
}

/**
 * A failure is waived when an allowed-diffs entry for the same check lists its
 * `diffId` in `match` (comma-separated ids or `*`). Entries still "pending H2" do not
 * waive anything; the report shows them as awaiting approval.
 */
export function classify(checkId, failures, diffs) {
	const forCheck = diffs.filter((d) => d.check === checkId && d.match);
	return failures.map((f) => {
		const entry = forCheck.find((d) => d.match === "*" || d.match.split(/,\s*/).includes(f.diffId));
		if (!entry) return { ...f, state: "fail" };
		return { ...f, state: entry.approved ? "allowed" : "awaiting-approval", allowedBy: entry.id };
	});
}

/** Fetch with a cap on requests per second and retries on 429/5xx. Never follows redirects unless asked. */
export function politeFetcher({ rps = 4, userAgent = "LamaticLabsVerify/1.0" } = {}) {
	let last = 0;
	const gap = 1000 / rps;
	return async function get(url, { redirect = "manual", method = "GET", retries = 3 } = {}) {
		for (let attempt = 0; ; attempt++) {
			const wait = last + gap - Date.now();
			if (wait > 0) await new Promise((r) => setTimeout(r, wait));
			last = Date.now();
			try {
				const res = await fetch(url, { redirect, method, headers: { "User-Agent": userAgent } });
				if ((res.status === 429 || res.status >= 500) && attempt < retries) {
					await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
					continue;
				}
				return res;
			} catch (e) {
				if (attempt >= retries) throw e;
				await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
			}
		}
	};
}

export function gitCommit(root) {
	try {
		const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
		const dirty = execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" }).trim() ? " (uncommitted changes)" : "";
		return sha + dirty;
	} catch {
		return "unknown";
	}
}

export function baselineHash(root) {
	const manifest = resolve(root, "baseline/manifest.json");
	if (!existsSync(manifest)) return "no baseline";
	return createHash("sha256").update(readFileSync(manifest)).digest("hex").slice(0, 12);
}

const csvCell = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;

/** Write reports/<timestamp>/summary.md, results.json and one CSV of failures per check. */
export function writeReport(root, { target, profile, results }) {
	const ts = new Date().toISOString().replace(/[:.]/g, "-");
	const dir = resolve(root, "reports", ts);
	mkdirSync(dir, { recursive: true });
	const rows = [];
	for (const r of results) {
		const failing = r.failures.filter((f) => f.state === "fail");
		const awaiting = r.failures.filter((f) => f.state === "awaiting-approval");
		const allowed = r.failures.filter((f) => f.state === "allowed");
		r.status = r.skipped ? "skipped" : failing.length ? "red" : awaiting.length ? "amber" : "green";
		if (r.failures.length) {
			const csv = ["id,state,allowed_by,detail,evidence", ...r.failures.map((f) => [f.id, f.state, f.allowedBy, f.detail, f.evidence].map(csvCell).join(","))];
			writeFileSync(resolve(dir, `${r.id}-failures.csv`), csv.join("\n"));
		}
		rows.push({ r, failing, awaiting, allowed });
	}
	const icon = { green: "🟢 pass", amber: "🟠 awaiting approval", red: "🔴 fail", skipped: "⚪ skipped" };
	const md = [
		`# Verification report`,
		"",
		`| | |`,
		`| --- | --- |`,
		`| Target | ${target} |`,
		`| Profile | ${profile} |`,
		`| Commit | ${gitCommit(root)} |`,
		`| Baseline | ${baselineHash(root)} |`,
		`| Run at | ${new Date().toISOString()} |`,
		"",
		"## Checks",
		"",
		"| Check | Status | Passed | Allowed diffs | What a red result means |",
		"| --- | --- | --- | --- | --- |",
		...rows.map(({ r, allowed }) => `| ${r.id} ${r.title} | ${icon[r.status]} | ${r.skipped ? r.skipped : `${r.passed}/${r.total}`} | ${allowed.length} | ${r.meaning} |`),
		"",
	];
	for (const { r, failing, awaiting } of rows) {
		if (!failing.length && !awaiting.length) continue;
		md.push(`### ${r.id} ${r.title}`, "");
		if (failing.length) {
			md.push(`${failing.length} failure(s). The worst five:`, "");
			for (const f of failing.slice(0, 5)) md.push(`- **${f.id}**: ${f.detail}${f.evidence ? ` ([evidence](${f.evidence}))` : ""}`);
			md.push("");
		}
		if (awaiting.length) md.push(`${awaiting.length} difference(s) match an allowed-diffs entry that still needs approval.`, "");
		md.push(`Full list: [${r.id}-failures.csv](./${r.id}-failures.csv)`, "");
	}
	writeFileSync(resolve(dir, "summary.md"), md.join("\n"));
	writeFileSync(resolve(dir, "results.json"), JSON.stringify({ target, profile, results }, null, 1));
	return dir;
}

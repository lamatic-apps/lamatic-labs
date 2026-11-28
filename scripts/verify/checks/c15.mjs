// C15 Security: no secret value or credential-shaped string in files git would
// commit or in reports; from Phase 3, the subscribe route rejects unexpected fields
// (added with WP 3.2). Threshold: 0 findings. Findings never print the secret.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";

export const id = "C15";
export const title = "Security";
export const meaning = "A secret or credential would be committed or published in a report.";

const SECRET_KEYS = ["BEEHIIV_API_KEY", "EMAIL_SMTP_PASS", "EMDASH_TOKEN", "EMDASH_ENCRYPTION_KEY", "LOOPS_API_KEY", "LOOPS_WEBHOOK_SECRET", "NEWSLETTER_UNSUBSCRIBE_SECRET", "AUDIENCE_HASH_SALT"];
const PATTERNS = [
	["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
	["EmDash token", /\bec_pat_[A-Za-z0-9_-]{16,}/],
	["EmDash encryption key", /\bemdash_enc_v1_[A-Za-z0-9_-]{43}\b/],
	["Cloudflare API token", /\b(?:CLOUDFLARE_API_TOKEN|CF_API_TOKEN)\s*[=:]\s*["']?[A-Za-z0-9_-]{30,}/],
	["Resend key", /\bre_[A-Za-z0-9]{8,}_[A-Za-z0-9]{16,}/],
	["generic bearer", /Authorization:\s*Bearer\s+[A-Za-z0-9._-]{24,}/],
];

function filesToScan(root) {
	// Everything git would track (tracked + untracked, minus ignored), plus reports/.
	const listed = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" }).split("\n").filter(Boolean);
	const reports = [];
	const walk = (d) => {
		if (!existsSync(d)) return;
		for (const f of readdirSync(d)) {
			const p = resolve(d, f);
			if (statSync(p).isDirectory()) walk(p);
			else reports.push(p);
		}
	};
	walk(resolve(root, "reports"));
	return [...listed.map((f) => resolve(root, f)), ...reports];
}

export async function run({ root, env }) {
	const secrets = SECRET_KEYS.map((k) => [k, env[k]]).filter(([, v]) => v && v.length >= 8);
	const failures = [];
	let total = 0;
	for (const file of filesToScan(root)) {
		if (!existsSync(file) || statSync(file).isDirectory() || statSync(file).size > 5_000_000) continue;
		if (file.endsWith("scripts/verify/checks/c15.mjs")) continue;
		total++;
		const text = readFileSync(file, "utf8");
		const rel = file.slice(root.length + 1);
		for (const [k, v] of secrets) if (text.includes(v)) failures.push({ id: `${rel}:${k}`, diffId: rel, detail: `contains the value of ${k}` });
		for (const [name, re] of PATTERNS) if (re.test(text)) failures.push({ id: `${rel}:${name}`, diffId: rel, detail: `looks like a ${name}` });
	}
	return { total, passed: total - new Set(failures.map((f) => f.diffId)).size, failures };
}

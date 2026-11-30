#!/usr/bin/env node
// WP 1.0 Preflight: one harmless, read-only call per credential.
// Writes reports/preflight.md with green/red per row. Never prints secret values.
//
//   pnpm preflight            all rows
//   pnpm preflight --phase 1  exit non-zero only if a Phase 1 row is red
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import net from "node:net";
import { resolve } from "node:path";
import tls from "node:tls";
import { promisify } from "node:util";
import { loadEnv, redact } from "./lib/env.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const env = loadEnv(ROOT);
const SECRET_KEYS = [
	"BEEHIIV_API_KEY",
	"LOOPS_API_KEY",
	"LOOPS_WEBHOOK_SECRET",
	"EMAIL_SMTP_USER",
	"EMAIL_SMTP_PASS",
	"NEWSLETTER_SECRET",
	"EMDASH_TOKEN",
];
const phaseArg = process.argv.indexOf("--phase");
const gatePhase = phaseArg > -1 ? Number(process.argv[phaseArg + 1]) : null;
const TIMEOUT_MS = 15_000;

const missing = (...keys) => keys.filter((k) => !env[k]);

async function getJson(url, headers) {
	const res = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
	let body = null;
	try {
		body = await res.json();
	} catch {}
	return { status: res.status, ok: res.ok, body };
}

// ---- checks -------------------------------------------------------------

async function checkBeehiiv() {
	const m = missing("BEEHIIV_API_KEY", "BEEHIIV_PUBLICATION_ID");
	if (m.length) return { ok: false, detail: `missing ${m.join(", ")}` };
	const r = await getJson(
		`https://api.beehiiv.com/v2/publications/${encodeURIComponent(env.BEEHIIV_PUBLICATION_ID)}`,
		{ Authorization: `Bearer ${env.BEEHIIV_API_KEY}` },
	);
	if (!r.ok) return { ok: false, detail: `HTTP ${r.status} from publication lookup` };
	const name = r.body?.data?.name ?? "(no name)";
	return { ok: true, detail: `publication found: ${name}` };
}

function checkPublicationIdFormat() {
	const id = env.BEEHIIV_PUBLICATION_ID;
	const expected = "pub_a608ed1c-e8e1-47c2-88dc-ef35842b333e";
	if (!id) return { ok: false, detail: "missing BEEHIIV_PUBLICATION_ID" };
	return id === expected
		? { ok: true, detail: "matches the ID observed on labs.lamatic.ai" }
		: { ok: false, detail: "differs from the ID observed on labs.lamatic.ai" };
}

async function checkLoopsKey() {
	const m = missing("LOOPS_API_KEY");
	if (m.length) return { ok: false, detail: "missing LOOPS_API_KEY" };
	const r = await getJson("https://app.loops.so/api/v1/api-key", {
		Authorization: `Bearer ${env.LOOPS_API_KEY}`,
	});
	if (!r.ok) return { ok: false, detail: `HTTP ${r.status} from GET /v1/api-key` };
	return { ok: true, detail: `key valid for team: ${r.body?.teamName ?? "(unnamed)"}` };
}

// Variables src/lib/loops-transport.ts fills. Required ones must be in the template.
const NEWSLETTER_REQUIRED_VARS = ["subject", "preview", "body", "unsubscribeUrl", "from"];

/** The Loops transactional email that carries newsletters: published, with the variables. Sends nothing. */
async function checkLoopsTemplate() {
	const m = missing("LOOPS_API_KEY", "LOOPS_TRANSACTIONAL_ID");
	if (m.length) return { ok: false, detail: `missing ${m.join(", ")}` };
	const auth = { Authorization: `Bearer ${env.LOOPS_API_KEY}` };
	const id = env.LOOPS_TRANSACTIONAL_ID;
	let vars;
	let name;
	const r = await getJson(`https://app.loops.so/api/v1/transactional-emails/${encodeURIComponent(id)}`, auth);
	if (r.ok) {
		if (!r.body?.publishedEmailMessageId) return { ok: false, detail: `"${r.body?.name}" exists but is not published` };
		vars = r.body.dataVariables ?? [];
		name = r.body.name;
	} else if (r.status === 401 || r.status === 403) {
		const list = await getJson("https://app.loops.so/api/v1/transactional?perPage=50", auth);
		if (!list.ok) return { ok: false, detail: `HTTP ${list.status} from GET /v1/transactional` };
		const hit = (list.body?.data ?? []).find((t) => t.id === id);
		if (!hit) return { ok: false, detail: "LOOPS_TRANSACTIONAL_ID is not among the published transactional emails" };
		vars = hit.dataVariables ?? [];
		name = hit.name;
	} else {
		return { ok: false, detail: `HTTP ${r.status} looking up LOOPS_TRANSACTIONAL_ID` };
	}
	const absent = NEWSLETTER_REQUIRED_VARS.filter((v) => !vars.includes(v));
	if (absent.length) return { ok: false, detail: `"${name}" is missing data variables: ${absent.join(", ")}` };
	return { ok: true, detail: `"${name}" is published with ${vars.join(", ")}; nothing sent` };
}


async function checkSmtp() {
	const m = missing("EMAIL_SMTP_HOST", "EMAIL_SMTP_USER", "EMAIL_SMTP_PASS");
	if (m.length) return { ok: false, detail: `missing ${m.join(", ")}` };
	const host = env.EMAIL_SMTP_HOST;
	const port = Number(env.EMAIL_SMTP_PORT || 587);
	if (port === 25) return { ok: false, detail: "port 25 is blocked on Workers; use 465 or 587" };
	await smtpAuthProbe(host, port, env.EMAIL_SMTP_USER, env.EMAIL_SMTP_PASS);
	return { ok: true, detail: `${host}:${port} accepted AUTH; no message sent` };
}

/** Connect, EHLO, STARTTLS (unless implicit TLS on 465), AUTH PLAIN, QUIT. Sends no mail. */
function smtpAuthProbe(host, port, user, pass) {
	return new Promise((resolvePromise, reject) => {
		let socket;
		let buffer = "";
		let waiter = null;
		const timer = setTimeout(() => fail(new Error("SMTP timeout")), TIMEOUT_MS);
		const fail = (e) => {
			clearTimeout(timer);
			socket?.destroy();
			reject(e);
		};
		const onData = (chunk) => {
			buffer += chunk.toString("utf8");
			// A reply is complete when a line has "NNN " (space, not dash) after the code.
			const last = buffer.split("\r\n").findLast((l) => /^\d{3} /.test(l));
			if (last && waiter) {
				const w = waiter;
				waiter = null;
				buffer = "";
				w(Number(last.slice(0, 3)), last);
			}
		};
		const expect = (codes) =>
			new Promise((ok, no) => {
				waiter = (code, line) =>
					codes.includes(code) ? ok(code) : no(new Error(`SMTP replied ${code}: ${line.slice(4, 80)}`));
			});
		const send = (line) => socket.write(`${line}\r\n`);
		const attach = (s) => {
			socket = s;
			s.on("data", onData);
			s.on("error", fail);
		};

		(async () => {
			const implicitTls = port === 465;
			attach(implicitTls ? tls.connect({ host, port, servername: host }) : net.connect({ host, port }));
			await expect([220]);
			send("EHLO preflight.local");
			await expect([250]);
			if (!implicitTls) {
				send("STARTTLS");
				await expect([220]);
				socket.removeAllListeners("data");
				socket.removeAllListeners("error");
				attach(tls.connect({ socket, servername: host }));
				await new Promise((ok) => socket.once("secureConnect", ok));
				send("EHLO preflight.local");
				await expect([250]);
			}
			send(`AUTH PLAIN ${Buffer.from(`\0${user}\0${pass}`).toString("base64")}`);
			await expect([235]);
			send("QUIT");
			clearTimeout(timer);
			socket.end();
			resolvePromise();
		})().catch(fail);
	});
}

function checkNewsletterSecret() {
	const v = env.NEWSLETTER_SECRET;
	if (!v) return { ok: false, detail: "missing NEWSLETTER_SECRET" };
	return v.length >= 32 ? { ok: true, detail: "present (also set it with wrangler secret put)" } : { ok: false, detail: "NEWSLETTER_SECRET is shorter than 32 characters" };
}

async function checkWrangler() {
	const local = resolve(ROOT, "node_modules/.bin/wrangler");
	const [cmd, args] = existsSync(local) ? [local, ["whoami"]] : ["npx", ["-y", "wrangler@4", "whoami"]];
	try {
		const { stdout } = await promisify(execFile)(cmd, args, {
			cwd: ROOT,
			timeout: 60_000,
			env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
		});
		if (/not authenticated/i.test(stdout)) return { ok: false, detail: "wrangler is not logged in; run pnpm wrangler login" };
		const account = stdout.match(/│\s*([^│]+?)\s*│\s*([0-9a-f]{32})\s*│/);
		return {
			ok: true,
			detail: account ? `logged in; account "${account[1]}"` : "logged in",
		};
	} catch (e) {
		const out = `${e.stdout ?? ""}${e.stderr ?? ""}`;
		if (/not authenticated|login/i.test(out)) return { ok: false, detail: "wrangler is not logged in; run pnpm wrangler login" };
		return { ok: false, detail: `wrangler whoami failed: ${out.split("\n").find(Boolean)?.slice(0, 120) ?? e.message}` };
	}
}

async function checkEmdash() {
	const m = missing("EMDASH_TOKEN", "EMDASH_SITE_URL");
	if (m.length) return { ok: false, detail: `missing ${m.join(", ")} (admin token is created in Settings, API Tokens)` };
	const base = env.EMDASH_SITE_URL.replace(/\/$/, "");
	const r = await getJson(`${base}/_emdash/api/content/posts?limit=1`, {
		Authorization: `Bearer ${env.EMDASH_TOKEN}`,
	});
	if (!r.ok) return { ok: false, detail: `HTTP ${r.status} from GET /_emdash/api/content/posts` };
	return { ok: true, detail: `API read OK at ${base}` };
}

// ---- run ----------------------------------------------------------------

const ROWS = [
	{ n: 1, name: "beehiiv API key (V2)", vars: "BEEHIIV_API_KEY", phases: [1, 2], run: checkBeehiiv },
	{ n: 2, name: "beehiiv publication ID", vars: "BEEHIIV_PUBLICATION_ID", phases: [1, 2], run: checkPublicationIdFormat },
	{ n: 11, name: "SMTP relay (admin magic links)", vars: "EMAIL_SMTP_HOST, EMAIL_SMTP_USER, EMAIL_SMTP_PASS", phases: [1], run: checkSmtp },
	{ n: "-", name: "Cloudflare (wrangler login)", vars: "wrangler OAuth on this machine", phases: [1, 2, 3], run: checkWrangler },
	{ n: "-", name: "EmDash admin token", vars: "EMDASH_TOKEN, EMDASH_SITE_URL", phases: [2], run: checkEmdash },
	{ n: 12, name: "Loops API key", vars: "LOOPS_API_KEY", phases: [3], run: checkLoopsKey },
	{ n: 13, name: "Loops newsletter template", vars: "LOOPS_TRANSACTIONAL_ID", phases: [3], run: checkLoopsTemplate },
	{ n: "-", name: "Newsletter signing secret", vars: "NEWSLETTER_SECRET", phases: [3], run: checkNewsletterSecret },
];

const results = [];
for (const row of ROWS) {
	let r;
	try {
		r = await row.run();
	} catch (e) {
		r = { ok: false, detail: e?.message ?? String(e) };
	}
	r.detail = redact(r.detail, env, SECRET_KEYS).replace(/\|/g, "\\|");
	results.push({ ...row, ...r });
	console.log(`${r.ok ? "GREEN" : "RED  "}  ${row.name}: ${r.detail}`);
}

const now = new Date().toISOString();
const phaseStatus = [1, 2, 3].map((p) => {
	const needed = results.filter((r) => r.phases.includes(p));
	const red = needed.filter((r) => !r.ok);
	return { p, ready: red.length === 0, red: red.map((r) => r.name) };
});

const md = [
	"# Preflight report",
	"",
	`Run at ${now}. One read-only call per credential; no secret values are shown.`,
	"",
	"## Can each phase start?",
	"",
	"| Phase | Ready | Blocking rows |",
	"| --- | --- | --- |",
	...phaseStatus.map((s) => `| ${s.p} | ${s.ready ? "🟢 yes" : "🔴 no"} | ${s.red.join(", ") || "none"} |`),
	"",
	"## Credentials",
	"",
	"| # | Credential | Env var | Needed in phase | Status | What the check found |",
	"| --- | --- | --- | --- | --- | --- |",
	...results.map(
		(r) =>
			`| ${r.n} | ${r.name} | \`${r.vars}\` | ${r.phases.join(", ") || "none"} | ${r.ok ? "🟢 green" : "🔴 red"} | ${r.detail} |`,
	),
	"",
	"Re-run with `pnpm preflight` after adding values to `.env` (see `.env.example`).",
	"",
].join("\n");

mkdirSync(resolve(ROOT, "reports"), { recursive: true });
writeFileSync(resolve(ROOT, "reports/preflight.md"), md);
console.log("\nWrote reports/preflight.md");

if (gatePhase) {
	const s = phaseStatus.find((x) => x.p === gatePhase);
	process.exitCode = s?.ready ? 0 : 1;
}

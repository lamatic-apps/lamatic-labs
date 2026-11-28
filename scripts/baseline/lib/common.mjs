// Shared helpers for the baseline capture (WP 1.1).
// Never log secret values: callers pass the env object around, and errors go through redact().
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnv, redact } from "../../lib/env.mjs";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
export const BASE = join(ROOT, "baseline");
export const RAW = join(BASE, "raw");
export const SITE = "https://labs.lamatic.ai";
export const HOST = "labs.lamatic.ai";
export const UA = "LamaticLabsMigrationBot/1.0 (+https://labs.lamatic.ai; baseline capture)";
export const SECRET_KEYS = ["BEEHIIV_API_KEY", "AUDIENCE_HASH_SALT", "LOOPS_API_KEY", "EMDASH_TOKEN"];

export const env = loadEnv(ROOT);
export const safe = (t) => redact(t, env, SECRET_KEYS);

export const args = Object.fromEntries(
	process.argv.slice(2).map((a) => {
		const m = a.match(/^--([^=]+)(?:=(.*))?$/);
		return m ? [m[1], m[2] ?? true] : [a, true];
	}),
);
export const FORCE = !!args.force;

export function ensureDir(p) {
	mkdirSync(p, { recursive: true });
	return p;
}
export const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
export const sha1 = (s) => createHash("sha1").update(s).digest("hex");

/** Deterministic JSON: object keys keep insertion order, arrays as given, 2-space indent, trailing newline. */
export function writeJson(path, data) {
	ensureDir(dirname(path));
	writeFileSync(path, JSON.stringify(data, null, 2) + "\n");
}
export function readJson(path, fallback = undefined) {
	if (!existsSync(path)) {
		if (fallback !== undefined) return fallback;
		throw new Error(`missing ${relative(ROOT, path)}`);
	}
	return JSON.parse(readFileSync(path, "utf8"));
}
export function walkFiles(dir) {
	if (!existsSync(dir)) return [];
	const out = [];
	for (const name of readdirSync(dir)) {
		const p = join(dir, name);
		if (statSync(p).isDirectory()) out.push(...walkFiles(p));
		else out.push(p);
	}
	return out;
}

export const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a.map((x) => safe(x)));
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- rate limiting
// One global token bucket for labs.lamatic.ai: at most 2 requests per second.
const limiters = new Map();
export function limiter(name, perSecond) {
	if (!limiters.has(name)) limiters.set(name, { next: 0, gap: 1000 / perSecond, chain: Promise.resolve() });
	const l = limiters.get(name);
	return () => {
		const p = l.chain.then(async () => {
			const now = Date.now();
			const wait = Math.max(0, l.next - now);
			l.next = Math.max(now, l.next) + l.gap;
			if (wait) await sleep(wait);
		});
		l.chain = p;
		return p;
	};
}
export const siteSlot = limiter("site", 2);
export const stats = { siteRequests: 0, retries: 0, errors: [] };

/**
 * GET a labs.lamatic.ai URL without following redirects automatically; follow them manually
 * (each hop rate-limited) and return the chain. Retries 429/5xx/network errors with backoff.
 */
export async function siteGet(url, { maxHops = 10 } = {}) {
	const chain = [];
	let current = url;
	for (let hop = 0; hop <= maxHops; hop++) {
		const res = await getWithRetry(current);
		const location = res.headers.get("location");
		if (res.status >= 300 && res.status < 400 && location) {
			const next = new URL(location, current).toString();
			chain.push({ url: current, status: res.status, location: next });
			await res.arrayBuffer().catch(() => {});
			if (new URL(next).host !== HOST) {
				return { chain, final_url: next, status: null, offsite: true, body: null, headers: {} };
			}
			current = next;
			continue;
		}
		const body = await res.text();
		return {
			chain,
			final_url: current,
			status: res.status,
			body,
			headers: {
				"content-type": res.headers.get("content-type"),
				"x-robots-tag": res.headers.get("x-robots-tag"),
				"cache-control": res.headers.get("cache-control"),
				"last-modified": res.headers.get("last-modified"),
			},
		};
	}
	return { chain, final_url: current, status: null, error: "too many redirects", body: null, headers: {} };
}

async function getWithRetry(url, attempt = 0) {
	await siteSlot();
	stats.siteRequests++;
	try {
		const res = await fetch(url, {
			redirect: "manual",
			headers: { "user-agent": UA, accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8" },
		});
		if ((res.status === 429 || res.status >= 500) && attempt < 5) {
			stats.retries++;
			const ra = Number(res.headers.get("retry-after")) || 0;
			await sleep(Math.max(ra * 1000, 2000 * 2 ** attempt));
			return getWithRetry(url, attempt + 1);
		}
		return res;
	} catch (e) {
		if (attempt < 5) {
			stats.retries++;
			await sleep(2000 * 2 ** attempt);
			return getWithRetry(url, attempt + 1);
		}
		throw e;
	}
}

// ---------------------------------------------------------------- URL helpers
export function normPath(p) {
	// Path + query as used for identity in urls.json. Lowercase host stripped.
	const u = new URL(p, SITE);
	return u.pathname + u.search;
}
export function kindOf(pathq) {
	const p = new URL(pathq, SITE).pathname.replace(/\/+$/, "") || "/";
	if (p === "/") return "home";
	if (p === "/archive") return "archive";
	if (/^\/p\/[^/]+$/.test(p)) return "post";
	if (/^\/t\/[^/]+$/.test(p)) return "tag";
	if (/^\/authors\/[^/]+$/.test(p)) return "author";
	if (["/authors", "/recommendations", "/subscribe", "/tags", "/upgrade"].includes(p)) return "page";
	return "other";
}
export function twinOf(pathq) {
	const u = new URL(pathq, SITE);
	if (u.pathname === "/") return null;
	u.pathname = u.pathname.endsWith("/") ? u.pathname.replace(/\/+$/, "") : u.pathname + "/";
	return u.pathname + u.search;
}
/** Canonical identity: no trailing slash (except "/"). */
export function baseOf(pathq) {
	const u = new URL(pathq, SITE);
	if (u.pathname !== "/") u.pathname = u.pathname.replace(/\/+$/, "") || "/";
	return u.pathname + u.search;
}
export function safeName(pathq) {
	const u = new URL(pathq, SITE);
	let s = u.pathname.replace(/^\/+|\/+$/g, "").replace(/\//g, "__") || "index";
	if (u.search) s += "~" + u.search.slice(1).replace(/[^a-zA-Z0-9]+/g, "-");
	if (pathq !== baseOf(pathq)) s += "~slash";
	return s.replace(/[^a-zA-Z0-9_.~-]/g, "_").slice(0, 180);
}
export function recordPath(pathq, kind = kindOf(pathq)) {
	return join(BASE, "pages", kind, safeName(pathq) + ".json");
}
export function rawHtmlPath(pathq) {
	return join(RAW, "http", safeName(pathq) + ".html");
}
export function renderedHtmlPath(pathq) {
	return join(RAW, "rendered", safeName(pathq) + ".html");
}

export const normWs = (s) => String(s ?? "").replace(/\s+/g, " ").trim();

// Paths we never request: private/per-user routes, robots-disallowed routes, Cloudflare traps.
export function isPrivateOrDisallowed(pathq) {
	const p = new URL(pathq, SITE).pathname;
	return (
		/^\/subscribe\/[0-9a-f-]{36}\//i.test(p) ||
		/^\/community\/(members\/me|messages|notifications)/.test(p) ||
		/^\/(login|authenticate|unsubscribe|visit_token|page_view|nectar_analytics|post_insights|posts_insights)/.test(p) ||
		/^\/polls\/.*\/(results|response)/.test(p) ||
		/^\/p\/[^/]+\/likes/.test(p) ||
		p.startsWith("/cdn-cgi/")
	);
}

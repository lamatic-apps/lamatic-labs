// Read-only beehiiv API v2 client. Only GET requests are ever made.
import { env, sleep, safe } from "./common.mjs";

const API = "https://api.beehiiv.com/v2";

export function pubId() {
	const id = env.BEEHIIV_PUBLICATION_ID;
	if (!id) throw new Error("BEEHIIV_PUBLICATION_ID missing");
	return id;
}

export async function bh(path, params = {}, attempt = 0) {
	if (!env.BEEHIIV_API_KEY) throw new Error("BEEHIIV_API_KEY missing");
	const url = new URL(API + path);
	for (const [k, v] of Object.entries(params)) {
		if (Array.isArray(v)) v.forEach((x) => url.searchParams.append(k, x));
		else if (v !== undefined && v !== null) url.searchParams.set(k, v);
	}
	const res = await fetch(url, {
		method: "GET",
		headers: { authorization: `Bearer ${env.BEEHIIV_API_KEY}`, accept: "application/json" },
	});
	if ((res.status === 429 || res.status >= 500) && attempt < 6) {
		const ra = Number(res.headers.get("retry-after")) || 0;
		await sleep(Math.max(ra * 1000, 1500 * 2 ** attempt));
		return bh(path, params, attempt + 1);
	}
	const text = await res.text();
	if (!res.ok) {
		const err = new Error(safe(`beehiiv GET ${url.pathname} -> ${res.status}: ${text.slice(0, 300)}`));
		err.status = res.status;
		throw err;
	}
	await sleep(250); // stay well inside beehiiv's rate limit
	return JSON.parse(text);
}

/** Page through a list endpoint. Uses cursor pagination when the API offers it, else page numbers. */
export async function bhAll(path, params = {}, { onPage } = {}) {
	const out = [];
	let cursor;
	let page = 1;
	for (;;) {
		const p = { ...params, limit: params.limit ?? 100 };
		if (cursor) p.cursor = cursor;
		else if (page > 1) p.page = page;
		const res = await bh(path, p);
		const data = res.data ?? [];
		out.push(...data);
		onPage?.(res, out.length);
		if (res.next_cursor || res.has_more) {
			if (!res.next_cursor || !res.has_more) break;
			cursor = res.next_cursor;
			continue;
		}
		if (res.total_pages && page < res.total_pages) {
			page++;
			continue;
		}
		break;
	}
	return out;
}

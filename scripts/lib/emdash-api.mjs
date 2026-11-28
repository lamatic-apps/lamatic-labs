// Minimal client for the EmDash REST API (/_emdash/api) and its MCP endpoint.
// Bearer auth with EMDASH_TOKEN; never logs the token.
import { loadEnv, redact } from "./env.mjs";

export function emdashClient(env = loadEnv()) {
	const base = (env.EMDASH_SITE_URL || "").replace(/\/$/, "");
	const token = env.EMDASH_TOKEN;
	if (!base || !token) throw new Error("EMDASH_SITE_URL and EMDASH_TOKEN must be set");
	const headers = { Authorization: `Bearer ${token}` };

	async function request(method, path, body, { raw = false, retries = 4 } = {}) {
		const url = `${base}/_emdash/api${path}`;
		for (let attempt = 0; ; attempt++) {
			const init = { method, headers: { ...headers } };
			if (body instanceof FormData) init.body = body;
			else if (body !== undefined) {
				init.headers["Content-Type"] = "application/json";
				init.body = JSON.stringify(body);
			}
			const res = await fetch(url, init);
			if ((res.status === 429 || res.status >= 500) && attempt < retries) {
				await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
				continue;
			}
			if (raw) return res;
			const text = await res.text();
			let json;
			try {
				json = JSON.parse(text);
			} catch {
				json = { success: false, error: { message: text.slice(0, 300) } };
			}
			if (!res.ok || json.success === false) {
				const err = new Error(
					redact(`${method} ${path} -> ${res.status} ${json.error?.code ?? ""} ${json.error?.message ?? ""}`, env, ["EMDASH_TOKEN"]),
				);
				err.status = res.status;
				err.body = json;
				throw err;
			}
			return json.data;
		}
	}

	let mcpId = 0;
	async function mcp(tool, args) {
		const res = await fetch(`${base}/_emdash/api/mcp`, {
			method: "POST",
			headers: { ...headers, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
			body: JSON.stringify({ jsonrpc: "2.0", id: ++mcpId, method: "tools/call", params: { name: tool, arguments: args } }),
		});
		const text = await res.text();
		// Streamable HTTP may answer as SSE; take the last data: line.
		const payload = text.trim().startsWith("{")
			? JSON.parse(text)
			: JSON.parse(text.split("\n").filter((l) => l.startsWith("data:")).pop().slice(5));
		if (payload.error) throw new Error(`MCP ${tool}: ${payload.error.message}`);
		const result = payload.result;
		if (result?.isError) throw new Error(`MCP ${tool}: ${result.content?.map((c) => c.text).join(" ")}`);
		const textOut = result?.content?.find((c) => c.type === "text")?.text;
		if (result?.structuredContent) return result.structuredContent;
		try {
			return JSON.parse(textOut);
		} catch {
			return textOut;
		}
	}

	return {
		base,
		get: (p, o) => request("GET", p, undefined, o),
		post: (p, b, o) => request("POST", p, b, o),
		put: (p, b, o) => request("PUT", p, b, o),
		del: (p, o) => request("DELETE", p, undefined, o),
		request,
		mcp,
	};
}

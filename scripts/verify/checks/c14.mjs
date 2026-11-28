// C14 Idempotency: re-run the content import (and, from Phase 3, the subscriber
// transform). A second run over unchanged source must create 0 and update 0.
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

export const id = "C14";
export const title = "Idempotency";
export const meaning = "Re-running an import would create duplicates or rewrite content, so the cutover delta import is not safe.";

export async function run({ root, profile }) {
	const importer = resolve(root, "scripts/import/import.mjs");
	const flags = profile === "fixture" ? ["--fixture"] : [];
	let out;
	try {
		out = execFileSync("node", [importer, ...flags, "--skip-bookmark"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30 * 60_000 });
	} catch (e) {
		out = e.stdout ?? "";
	}
	const json = out.slice(out.indexOf("{"), out.lastIndexOf("}") + 1);
	let stats;
	try {
		stats = JSON.parse(json);
	} catch {
		return { total: 1, passed: 0, failures: [{ id: "import", diffId: "import", detail: "importer output could not be read", evidence: out.slice(-400) }] };
	}
	const failures = [];
	for (const k of ["created", "updated", "published", "mediaUploaded", "bylinesCreated", "tagsCreated"]) {
		if (stats[k]) failures.push({ id: `import:${k}`, diffId: `import:${k}`, detail: `second run ${k} = ${stats[k]} (expected 0)` });
	}
	return { total: 6, passed: 6 - failures.length, failures };
}

// Loads .env into a plain object without touching process output.
// Secret values must never be logged; callers only test presence or pass
// values straight into requests.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

export function loadEnv(root = process.cwd()) {
	const env = { ...process.env };
	const file = resolve(root, ".env");
	if (!existsSync(file)) return env;
	for (const raw of readFileSync(file, "utf8").split(/\r?\n/)) {
		const line = raw.trim();
		if (!line || line.startsWith("#")) continue;
		const eq = line.indexOf("=");
		if (eq === -1) continue;
		const key = line.slice(0, eq).trim();
		let value = line.slice(eq + 1).trim();
		if (/^(["']).*\1$/.test(value)) value = value.slice(1, -1);
		// Real environment wins over the file, so CI secrets override local values.
		if (env[key] === undefined || env[key] === "") env[key] = value;
	}
	return env;
}

/** Replace every known secret value in a string, so error text is safe to write. */
export function redact(text, env, keys) {
	let out = String(text ?? "");
	for (const k of keys) {
		const v = env[k];
		if (v && v.length >= 4) out = out.split(v).join(`<${k}>`);
	}
	return out;
}

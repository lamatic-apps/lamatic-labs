// Perceptual image hashing (dHash, 64-bit) with a per-URL on-disk cache, so each image is fetched once.
// Hamming distance between two dHash hex strings is what C5 compares (pass: <= 5).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { RAW, UA, sha256, sha1, ensureDir, limiter, sleep, readJson, writeJson, HOST, siteSlot, stats } from "./common.mjs";

const CACHE = join(RAW, "images", "index.json");
let index = null;
let dirty = 0;
const mediaSlot = limiter("media", 6);

function load() {
	if (!index) index = readJson(CACHE, {});
	return index;
}
export function saveIndex() {
	if (index && dirty) {
		writeJson(CACHE, index);
		dirty = 0;
	}
}

export async function dhash(buf) {
	const { data } = await sharp(buf, { animated: false, limitInputPixels: false })
		.flatten({ background: "#ffffff" })
		.grayscale()
		.resize(9, 8, { fit: "fill" })
		.raw()
		.toBuffer({ resolveWithObject: true });
	let bits = "";
	for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bits += data[y * 9 + x] > data[y * 9 + x + 1] ? "1" : "0";
	return BigInt("0b" + bits).toString(16).padStart(16, "0");
}
export function hamming(a, b) {
	let x = BigInt("0x" + a) ^ BigInt("0x" + b);
	let n = 0;
	while (x) {
		n += Number(x & 1n);
		x >>= 1n;
	}
	return n;
}

/** {dhash, natural_width, natural_height, content_type, bytes, sha256} or {error}. Cached by URL. */
export async function imageInfo(url) {
	const idx = load();
	if (idx[url]) return idx[url];
	if (!/^https?:/.test(url)) return { error: "not http(s)" };
	let info;
	for (let attempt = 0; attempt < 4; attempt++) {
		try {
			const host = new URL(url).host;
			if (host === HOST) {
				await siteSlot();
				stats.siteRequests++;
			} else await mediaSlot();
			const res = await fetch(url, { headers: { "user-agent": UA, accept: "image/avif,image/webp,image/png,image/*;q=0.8,*/*;q=0.5" } });
			if (res.status === 429 || res.status >= 500) {
				await sleep(2000 * 2 ** attempt);
				continue;
			}
			const buf = Buffer.from(await res.arrayBuffer());
			const ct = res.headers.get("content-type") || "";
			info = { status: res.status, content_type: ct, bytes: buf.length, sha256: sha256(buf) };
			if (res.ok) {
				ensureDir(join(RAW, "images"));
				writeFileSync(join(RAW, "images", sha1(url) + ".bin"), buf);
				try {
					const meta = await sharp(buf, { animated: false }).metadata();
					info.natural_width = meta.width ?? null;
					info.natural_height = meta.height ?? null;
					info.dhash = await dhash(buf);
				} catch (e) {
					info.dhash = null;
					info.error = "not decodable: " + String(e.message).slice(0, 80);
				}
			} else info.error = `HTTP ${res.status}`;
			break;
		} catch (e) {
			info = { error: String(e.message || e).slice(0, 120) };
			await sleep(1500 * 2 ** attempt);
		}
	}
	idx[url] = info;
	if (++dirty >= 25) saveIndex();
	return info;
}

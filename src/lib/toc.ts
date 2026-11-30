// Table of contents from a post's Portable Text, and the heading ids it links to.
type Block = { _type?: string; style?: string; anchor?: string; listItem?: string; children?: Array<{ text?: string }> };

const textOf = (b: Block) => (b.children ?? []).map((c) => c.text ?? "").join("").trim();

/** beehiiv's anchor when the import kept one, else a slug of the heading text. */
export function headingId(b: Block): string {
	if (b.anchor) return b.anchor;
	return textOf(b)
		.toLowerCase()
		.normalize("NFKD")
		.replace(/[̀-ͯ]/g, "")
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 64);
}

export interface TocItem {
	id: string;
	text: string;
	level: number;
}

/** The two highest heading levels the post uses (beehiiv posts often start at h3). */
export function buildToc(content: unknown): TocItem[] {
	const blocks = (Array.isArray(content) ? content : []) as Block[];
	const heads = blocks.filter((b) => b._type === "block" && /^h[1-4]$/.test(b.style ?? "") && textOf(b) && !b.listItem);
	if (!heads.length) return [];
	const levels = [...new Set(heads.map((b) => Number(b.style!.slice(1))))].sort().slice(0, 2);
	return heads
		.filter((b) => levels.includes(Number(b.style!.slice(1))) && !/^table of contents$/i.test(textOf(b)))
		.map((b) => ({ id: headingId(b), text: textOf(b), level: levels.indexOf(Number(b.style!.slice(1))) }));
}

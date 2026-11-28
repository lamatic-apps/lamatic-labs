// Card data for listings (home, archive, tag and author pages): the fields
// labs.lamatic.ai shows on every post card, in its formats.
//   tag label · title · subtitle · avatars with "+N" · "Aug 14, 2026" · "N min read"
import { getTermsForEntries, type ContentBylineCredit, type ContentEntry, type InferCollectionData, type PortableTextBlock } from "emdash";

export type Post = ContentEntry<InferCollectionData<"posts">>;

export interface CardAuthor {
	name: string;
	slug: string;
	avatar: string | null;
}

export interface CardData {
	post: Post;
	href: string;
	title: string;
	subtitle: string | null;
	tag: { slug: string; label: string } | null;
	tags: Array<{ slug: string; label: string }>;
	authors: CardAuthor[];
	date: string | null;
	isoDate: string | null;
	readTime: string;
}

// beehiiv's estimate is close to words / 250, rounded up. Calibrated against
// the baseline's "N min read" values (check C8); a post can override it.
const WORDS_PER_MINUTE = 250;

function textOf(blocks: unknown): string {
	if (!Array.isArray(blocks)) return "";
	const out: string[] = [];
	for (const b of blocks as Array<Record<string, any>>) {
		if (b._type === "block") out.push((b.children ?? []).map((c: any) => c.text ?? "").join(""));
		else if (b._type === "pullquote") out.push(b.text ?? "");
		else if (b._type === "callout") out.push(textOf(b.body), textOf(b.note));
		else if (b._type === "table") for (const r of b.rows ?? []) for (const c of r.cells ?? []) out.push((c.content ?? []).map((s: any) => s.text ?? "").join(""));
		else if (b._type === "code") out.push(b.code ?? "");
		else if (b._type === "image" && b.caption) out.push(b.caption);
		else if (b._type === "htmlBlock") out.push(String(b.html ?? "").replace(/<[^>]+>/g, " "));
	}
	return out.join(" ");
}

export function readMinutes(post: Post): number {
	const override = (post.data as any).read_time_minutes;
	if (typeof override === "number" && override > 0) return override;
	const words = textOf(post.data.content as PortableTextBlock[]).split(/\s+/).filter(Boolean).length;
	return Math.max(1, Math.ceil(words / WORDS_PER_MINUTE));
}

const DATE = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

export function avatarUrl(locals: App.Locals, credit: ContentBylineCredit): string | null {
	const key = (credit.byline as any).avatarStorageKey as string | undefined;
	if (!key) return null;
	return (locals as any).emdash?.getPublicMediaUrl?.(key) ?? `/_emdash/api/media/file/${key.split("/").map(encodeURIComponent).join("/")}`;
}

/**
 * Build card data for many posts with one batched terms query.
 * `preferTags`: the chip shows the first of these the post has (a section's own
 * tag, as on the live site), else the post's first tag.
 */
export async function toCards(posts: Post[], locals: App.Locals, preferTags: string[] = []): Promise<CardData[]> {
	if (!posts.length) return [];
	const termsByEntry = await getTermsForEntries("posts", posts.map((p) => p.data.id), "tag");
	return posts.map((post) => {
		const tags = (termsByEntry.get(post.data.id) ?? []).map((t: any) => ({ slug: t.slug, label: t.label }));
		const published = post.data.publishedAt ? new Date(post.data.publishedAt) : null;
		return {
			post,
			href: `/p/${post.id}`,
			title: post.data.title || "Untitled",
			subtitle: ((post.data as any).subtitle as string) || (post.data.excerpt as string) || null,
			tag:
				preferTags.map((s) => tags.find((t) => t.slug === s)).find(Boolean) ??
				tags.find((t) => t.slug === (post.data as any).primary_tag) ??
				tags[0] ??
				null,
			tags,
			authors: (post.data.bylines ?? []).map((credit) => ({
				name: credit.byline.displayName,
				slug: (credit.byline as any).slug,
				avatar: avatarUrl(locals, credit),
			})),
			date: published ? DATE.format(published) : null,
			isoDate: published ? published.toISOString() : null,
			readTime: `${readMinutes(post)} min read`,
		};
	});
}

/** "Lamatic Labs, +1": first author's name, the rest as a count (live site format). */
export function authorLine(authors: CardAuthor[]): string {
	if (!authors.length) return "";
	return authors.length > 1 ? `${authors[0].name}, +${authors.length - 1}` : authors[0].name;
}

// beehiiv listings show 9 posts per page at ?page=N; EmDash queries by offset.
import { getEmDashCollection } from "emdash";
import { toCards, type Post } from "./cards";

export const PAGE_SIZE = 9;

export function pageFrom(url: URL): number | null {
	const raw = url.searchParams.get("page");
	if (raw === null) return 1;
	const n = Number(raw);
	return Number.isInteger(n) && n >= 1 ? n : null;
}

export async function loadPage(locals: App.Locals, page: number, where?: Record<string, unknown>, preferTags: string[] = []) {
	// One extra row tells us whether a next page exists. Hidden-from-feed posts are skipped.
	const result = await getEmDashCollection("posts", {
		status: "published",
		orderBy: { published_at: "desc" },
		limit: PAGE_SIZE + 1,
		offset: (page - 1) * PAGE_SIZE,
		...(where ? { where: where as any } : {}),
	});
	const visible = result.entries.filter((p) => !(p.data as any).hidden_from_feed) as Post[];
	return {
		cards: await toCards(visible.slice(0, PAGE_SIZE), locals, preferTags),
		hasMore: result.entries.length > PAGE_SIZE,
		cacheHint: result.cacheHint,
	};
}

import { defineMiddleware } from "astro:middleware";

// beehiiv served every page at both /path and /path/, and the slash variants carry
// real search traffic. One 301 hop to the canonical (no trailing slash) path keeps
// that traffic and the links pointing at it (checks C1, C2). Query strings are kept.
// EmDash's own routes and well-known files are left alone: Astro's trailingSlash
// stays "ignore" because "always"/"never" would break /_emdash.
const SKIP = /^\/(_emdash|_astro|_image|\.well-known)(\/|$)/;

export const onRequest = defineMiddleware((context, next) => {
	const { pathname, search } = context.url;
	if (pathname.length > 1 && pathname.endsWith("/") && !SKIP.test(pathname)) {
		const canonical = pathname.replace(/\/+$/, "") || "/";
		return new Response(null, {
			status: 301,
			headers: { Location: `${canonical}${search}`, "Cache-Control": "public, max-age=3600" },
		});
	}
	return next();
});

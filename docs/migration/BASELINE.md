# Baseline format (WP 1.1)

The baseline is the frozen record of labs.lamatic.ai as it was before the migration. Every later
check (C1 to C16 in [PLAN.md](./PLAN.md)) reads it; nothing writes to it after capture. A
re-baseline needs gate H2.

Capture with `pnpm baseline` (all steps) or `node scripts/baseline/run.mjs --only=<step>[,<step>]`.
Steps are resumable: each skips work already on disk unless `--force` is passed. Run it outside the
agent sandbox (it needs the network) with `.env` holding `BEEHIIV_API_KEY`,
`BEEHIIV_PUBLICATION_ID` and `AUDIENCE_HASH_SALT`.

| Step | Writes |
| --- | --- |
| `api` | `api/` |
| `inventory` | `urls.json`, `sources/sitemap.json`, `raw/http/` |
| `render` | `raw/rendered/`, `logs/render.json` |
| `extract` | `pages/<kind>/*.json` |
| `listings` | `listings.json` |
| `design` | `design/` |
| `screenshots` | `screenshots.json`, `screenshots/` |
| `lighthouse` | `lighthouse.json` |
| `email` | `email/` |
| `audience` | `audience.json` |
| `manifest` | `manifest.json`, `reports/<timestamp>/summary.md` |

`sources/analytics-pages-12m.json`, `sources/automations.json` and `sources/mcp-audience.json` were
captured once through the beehiiv MCP connector (read-only tools); the scripts read them but don't
regenerate them.

## Conventions

- **Paths.** A URL's identity is its path plus query with no trailing slash (`/p/slug`,
  `/archive?page=2`, `/` for home). Only `?page=N` queries are kept from links.
- **Kinds.** `home` (`/`), `archive` (`/archive`), `post` (`/p/{slug}`), `tag` (`/t/{slug}`),
  `author` (`/authors/{slug}`), `page` (`/authors`, `/recommendations`, `/subscribe`, `/tags`,
  `/upgrade`), `other` (everything else).
- **File names.** `safeName(path)`: strip slashes at the ends, `/` becomes `__`, a query becomes
  `~page-2`, a trailing-slash twin gets `~slash`. `/` is `index`. So `/p/mcp` is `p__mcp`,
  `/archive?page=2` is `archive~page-2`.
- **Text.** All text fields are whitespace-normalised (runs of whitespace become one space, trimmed).
  Strings are copied verbatim, typos included.
- **Image hashes.** `dhash` is a 64-bit difference hash (16 hex chars) of the image as served,
  flattened on white, greyscale, resized to 9x8. Compare with Hamming distance; C5 passes at 5 or less.
  `scripts/baseline/lib/phash.mjs` exports `dhash(buffer)` and `hamming(a, b)` so the checks hash the
  new site's images the same way.
- **Times** are ISO 8601 UTC.

## Layout

```
baseline/
  manifest.json            capture time, tool versions, counts, gaps, defects, SHA-256 per file
  urls.json                URL inventory (C1, C2)
  pages/<kind>/<name>.json one record per page (C3, C4, C5, C7)
  listings.json            ordered cards per listing (C8)
  screenshots.json         screenshot index (C6); PNGs in screenshots/<width>/ (git-ignored)
  lighthouse.json          Lighthouse mobile medians (C10)
  audience.json            subscriber counts and salted hashes (C13)
  email/emails.json        last 10 sent emails (C12); HTML in email/raw/, PNGs in email/screenshots/
  design/                  computed styles, fonts, nav/footer verbatim, assets (templates)
  api/                     beehiiv API snapshots: posts, authors, content_tags, segments, publication
  sources/                 sitemap, 12-month analytics, automations, custom fields, suppression counts
  raw/                     git-ignored cache: raw HTTP responses, rendered DOM, images, Lighthouse reports
```

Git ignores `raw/`, `screenshots/` and every `.html`, `.png`, `.jpg` and `.webp` under `baseline/`
(see `.gitignore`). `manifest.json` still records the SHA-256 of each of those files.

## urls.json

```jsonc
{
  "captured_at": "…",
  "site": "https://labs.lamatic.ai",
  "counts": { "total": 0, "by_kind": { "post": 0 }, "by_status": { "200": 0, "404": 0 } },
  "gaps": ["…"],
  "not_requested": [{ "path": "/login", "pageviews": 5 }],   // private or robots-disallowed
  "urls": [{
    "path": "/p/slug",
    "url": "https://labs.lamatic.ai/p/slug",
    "kind": "post",
    "sources": ["analytics", "api", "crawl", "sitemap"],      // also known, probe-404, pagination-end-probe
    "variants_seen": ["/p/slug", "/p/slug/"],                // exact spellings the sources used
    "status": 200,                                           // final status; null on a network error
    "redirects": [{ "from": "/upgrade", "status": 307, "to": "https://…" }],
    "final_url": "https://labs.lamatic.ai/p/slug",
    "error": null,
    "twin": { "path": "/p/slug/", "status": 200, "redirects": [], "final_url": "…", "error": null },
    "explanation": null                                       // why it isn't a plain 200; "UNEXPLAINED: …" = real error
  }]
}
```

beehiiv serves trailing-slash twins with 200 and no redirect. The new site must 301 them (C1).

## pages/<kind>/<name>.json

One file per URL that returned 200 without a redirect, plus `pages/404/` for the 404 probe
(`/p/baseline-404-probe-does-not-exist`).

```jsonc
{
  "path": "/p/slug", "url": "…", "kind": "post", "status": 200, "redirects": [], "final_url": "…",
  "twin": { … },                         // as in urls.json
  "raw_html_sha256": "…",
  "head": {
    "title": "…", "meta_description": "…", "canonical": "…", "robots": "max-image-preview:large",
    "keywords": "…", "author": "…", "fb_app_id": "…", "theme_color": "#FAFAFAFF", "viewport": "…", "referrer": "…",
    "og": { "og:type": "article", "og:url": "…", "og:title": "…", "og:description": "…", "og:image": "…" },
    "twitter": { "twitter:card": "…", "twitter:title": "…" },
    "article": { "article:published_time": "…", "article:modified_time": "…", "article:author": "…" },
    "icons": [{ "rel": "icon", "href": "…", "sizes": null, "type": null }],
    "rss": [{ "title": "Lamatic Labs RSS Feed", "href": "…", "type": "application/rss+xml" }],
    "hreflang": [],
    "image_hashes": { "og:image": { "src": "…", "dhash": "…", "natural_width": 1200, "natural_height": 630 } }
  },
  "json_ld": [ { "@type": "Article", … }, { "@type": "BreadcrumbList", … } ],   // parsed as served
  "main": { "scope": "#content-blocks (article body only)", "text": "…", "text_sha256": "…", "word_count": 0 },
  "headings": [{ "level": 2, "text": "…", "id": "…" }],
  "images": [{ "region": "post_header|main", "src": "…", "alt": "", "caption": null, "width": 1210, "height": 679,
               "loading": "lazy", "link": null, "dhash": "…", "natural_width": 1210, "natural_height": 679 }],
  "links": [{ "region": "main|header|footer", "href": "…", "text": "…", "aria_label": null, "rel": null, "target": null }],
  "tables": [ [ ["Metric", "Definition"], ["…", "…"] ] ],          // table -> rows -> cell text
  "embeds": [{ "type": "youtube", "id": "U0HqvLBwWog", "src": "https://www.youtube.com/watch?v=U0HqvLBwWog" }],
  "counts": { "images": 0, "tables": 0, "table_cells": 0, "list_items": 0, "ordered_lists": 0, "unordered_lists": 0,
              "blockquotes": 0, "pull_quotes": 0, "quotes_total": 0, "embeds": 0, "code_blocks": 0,
              "headings": 0, "paragraphs": 0, "links": 0 },
  "rendered": true,                    // a Chromium-rendered DOM existed for this page
  "post": {                            // posts only, from the rendered DOM
    "breadcrumbs": [{ "text": "Home", "href": "/" }, { "text": "Posts", "href": "/archive" }, { "text": "<title>", "href": null }],
    "title": "…", "subtitle": "…",
    "authors": [{ "name": "…", "href": "https://labs.lamatic.ai/authors/…", "avatar": "…" }],
    "date_text": "Mar 19, 2026", "read_time_text": null,
    "tags": [{ "label": "Research", "href": "/t/research" }],
    "hero_image": { "src": "…", "alt": "…" },
    "keep_reading": { "heading": "Keep Reading", "cards": [ <card> ], "slugs": ["…"],
                      "view_more": { "text": "View more", "href": "https://labs.lamatic.ai:3002/archive" } },
    "recommended_posts_api": { "url": "/recommended_posts?post_id=…", "status": 200 }
  },
  "popups_seen": [],
  "cards": [ <card> ],                 // non-post pages: cards in the rendered main region
  "rendered_headings": [ … ]
}
```

Scopes. For posts, `main`, `headings`, `tables`, `embeds` and `counts` cover the article body only
(`#content-blocks`): no beehiiv header, byline, share widgets, subscribe boxes, Keep Reading or
footer. `images` also includes the post header (author avatars, hero) with `region: "post_header"`.
`links` covers the post column (header, body, Keep Reading) plus the site header and footer, tagged
by region. For other pages, `main` is the body minus the site header and footer.

Counts. `pull_quotes` counts beehiiv's ❝ quote blocks (`.dream-post-content-quote`); `blockquotes`
counts `<blockquote>`; `quotes_total` is both. YouTube embeds are lazy buttons, recognised by the
`<noscript>` "Watch on YouTube" link.

A **card** (home, archive, tag, author, Keep Reading):

```jsonc
{ "href": "/p/slug", "slug": "slug", "aria_label": "…", "tag": "Research", "tag_more": "+1",
  "title": "…", "subtitle": "…", "authors_text": "Lamatic Labs, +1",
  "author_avatars": [{ "name": "Lamatic Labs", "src": "…" }],
  "date_text": "Aug 17, 2026", "read_time_text": "6 min read",
  "cover_image": { "src": "…", "alt": "…" } }
```

## listings.json

```jsonc
{
  "home": { "path": "/", "sections": [{ "index": 2, "heading": "Featured", "heading_tag": "h3",
            "explore_all": [{ "text": "Explore All", "href": "…" }], "cards": [ <card> ], "slugs": [ … ],
            "tag_links": [{ "label": "Research", "href": "/t/research" }], "buttons": [], "images": [], "text": null }] },
  "archive": { "intro_text": "…", "filter_chips": ["How-to", …], "total_cards": 0,
               "pages": [{ "path": "/archive?page=2", "page": 2, "heading": "…", "cards": [ … ], "slugs": [ … ],
                           "load_more": { "tag": "a", "text": "Load more", "href": "/archive?page=3" },
                           "echo_of_previous_page": false }] },
  "load_more_mechanics": { "load_more": { "summary": "…", … }, "filter_chip_how_to": { … } },
  "tags":    { "<slug>": { "path": "/t/<slug>", "heading": "…", "description": "…", "total_cards": 0, "pages": [ … ] } },
  "authors": { "<slug>": { "path": "/authors/<slug>", "profile": { "name": "…", "texts": [ … ], "avatar": "…", "links": [ … ] },
                           "total_cards": 0, "pages": [ … ] } },
  "authors_index": { "links": [ … ] }, "tags_index": { "links": [ … ] }
}
```

`echo_of_previous_page: true` marks a `?page=N` URL that ignores the parameter and serves page 1
again; its `cards` are left empty so totals stay correct. Keep Reading comes from a client-side
`/recommended_posts` call; `manifest.keep_reading_determinism` says whether it is stable.

## screenshots.json

`{ captured_at, browser, user_agent, widths: [1440, 768, 390], popup_handling, most_viewed_source,
shots: [{ name, group, path, url, width, file, sha256, status, page_height, popups_dismissed, note }] }`.
`group` is `home`, `archive`, `tag`, `author`, `post`, `404` or `menu`. `file` is relative to
`baseline/` (`screenshots/1440/home.png`). Menu shots (`menu-product-open`, `menu-solutions-open`,
`menu-resources-open` at 1440; `menu-mobile-open` at 390) are viewport-only. `screenshots/gallery.html`
shows them side by side.

## lighthouse.json

`{ captured_at, lighthouse_version, chrome, config, runs_per_url: 3, pages: [{ path, url,
pageviews_12m, median_by: "performance score", median: <run>, metric_medians: { lcp_ms, cls, tbt_ms },
runs: [<run> x3] }] }` where a run is `{ performance, accessibility, best_practices, seo, lcp_ms, cls,
tbt_ms, fcp_ms, speed_index_ms, lcp_element, final_url, warnings }`. Scores are 0 to 1. Full reports are
in `raw/lighthouse/`.

## email/emails.json

`{ captured_at, selection, source, emails: [{ id, slug, title, subject_line, preview_text, platform,
publish_date_iso, html_file, html_bytes, html_sha256, text, text_sha256, links: [{ href, text }],
images: [{ src, alt, width }], screenshot: { file, width: 600, sha256 } }], automations }`.

## audience.json

`{ captured_at, source, hashing, total, publication_stats, counts: { status, tier, premium_tier_names,
utm_source, utm_medium, utm_channel, referring_site_host, created_month }, custom_fields: { inventory,
usage: { <name>: { kind, present, non_empty, distinct_values } } }, properties_on_subscription,
segments, suppressions: { total, by_reason_group, hashes_captured: false }, hashes: [{ h, status, tier }] }`.

`h` is `hex(HMAC-SHA256(AUDIENCE_HASH_SALT, lowercase(trim(email))))`, sorted by `h`. Hash the new
audience the same way, with the same salt, to reconcile. No raw address is stored anywhere in the
baseline.

## design/

| File | Contents |
| --- | --- |
| `styles.json` | `elements[width][name] = { page, tag, text, rect, styles: { <css property>: <computed value> } }` for 1440 and 390; `null` when the element doesn't exist there |
| `theme-variables.json` | CSS custom properties on `html`, `body` and the first section, computed and inline (beehiiv `--wt-*` theme tokens) |
| `header-nav.json` | Header logo and every nav item verbatim: `{ type: "link", label, href }` or `{ type: "dropdown", label, items: [{ label, description, href, icon_src, icon_svg }] }` |
| `footer.json` | Footer leaf text, links, images, buttons and inputs verbatim |
| `mobile-menu-text.json` | What the mobile menu shows after the header button is tapped |
| `fonts.json` | Loaded font faces, stylesheet links, Google Fonts CSS, inline `@font-face` rules, downloaded files and licence basis |
| `assets.json`, `assets/` | Header logo, footer images, favicons, home hero background and Labs logo; `assets/fonts/` holds the OFL font files |

## manifest.json

`{ captured_at, site, read_only, tools, counts, defects, keep_reading_determinism, gaps,
fetch_errors: { unexplained, render_failures }, broken_internal_links, non_200, artifacts: [{ file,
bytes, sha256 }] }`. `artifacts` covers every file under `baseline/` except `raw/`, `logs/` and the
manifest itself. A check can verify the baseline hasn't changed by re-hashing these files.

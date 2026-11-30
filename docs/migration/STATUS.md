# Migration status

The execution spec is [PLAN.md](./PLAN.md). This file records decisions, gate state and
what a human must do next. Update it whenever a gate or decision changes.

## Current position: WP 1.0 done, waiting at gate H1

`pnpm preflight` exists and writes `reports/preflight.md` (git-ignored). On the first run,
on 2026-11-27, every credential Phase 1 needs was red, so nothing past WP 1.0 has started.

## Decisions (D1 to D7)

| # | Decision | State | Value |
| --- | --- | --- | --- |
| D1 | Staging address | Decided | The Worker's workers.dev address in EmDash staging mode |
| D2 | Loops sending domain | **Needs a human** | Recommended: a subdomain such as `news.lamatic.ai` |
| D3 | Two live link defects (Research "Explore All" and Keep Reading "View more" on port 3002) | **Needs a human** | Recommended: fix both; proposed as AD-003 and AD-004 |
| D4 | "Powered by beehiiv" footer link | **Needs a human** | Recommended: remove; proposed as AD-001 |
| D5 | Admin login on staging | Decided | Magic links through the SMTP relay; passkeys after cutover |
| D6 | Infrastructure | Decided | The repo's native `wrangler.jsonc` and `pnpm deploy` |
| D7 | Double opt-in for new signups | **Needs a human** | Match beehiiv's current setting; a human confirms which it is |
| D8 | Newsletter send path (amends WP 3.3, C12, C13) | Decided 2026-11-27; risks to confirm at H5 | Newsletters go out as Loops transactional emails instead of campaigns; see "Newsletters through Loops transactional emails" below |

## Gates

| Gate | Unlocks | State |
| --- | --- | --- |
| H1 | Baseline capture (WP 1.1) | **Open:** needs a green Phase 1 preflight and D2, D3, D4, D7 recorded |
| H2 | Building against the baseline | Not reached |
| H3 | Phase 2 | Not reached |
| H4 | Phase 3 | Not reached |
| H5 | The Loops plugin on staging | Not reached |
| H6 | Full subscriber upload | Not reached |
| H7 | Scheduling cutover | Not reached |

## What a human needs to do for H1

1. ~~Run `pnpm wrangler login`~~ Done; preflight is green.
2. ~~Add `BEEHIIV_API_KEY`~~ Done; preflight is green.
3. Add the SMTP relay values to `.env`: `EMAIL_SMTP_HOST`, `EMAIL_SMTP_PORT`,
   `EMAIL_SMTP_USER` and `EMAIL_SMTP_PASS`, plus `EMAIL_SMTP_FROM_EMAIL` if the login
   isn't an email address.
4. Run `node scripts/preflight.mjs --phase 1` and confirm it exits 0. Inside the agent's
   sandbox, Node's `fetch` can't reach the APIs, so run it in a normal terminal.
5. Record D2, D3, D4 and D7 in the table above.
6. Start early: add the Loops sending-domain DNS records once D2 is chosen.
7. Download the beehiiv exports listed in PLAN.md, under "Files a human downloads", into
   `exports/`. The links expire after 24 hours.

## Newsletters through Loops transactional emails (D8)

Admin email (magic links, invites) stays on the SMTP relay. Newsletters run on
**emdash-newsletter 0.2.0** (installed 2026-11-30 at the owner's request, pinned exactly),
which keeps the list, double opt-in, unsubscribes, suppressions, campaigns, tracking and
the outbox in this site's D1 (`nl_` tables). It hands each rendered email to a custom
transport, `src/lib/loops-transport.ts`, which sends it as one Loops transactional email.

- **Package review (2026-11-30):** read the tarball before installing. No install scripts, no
  dependencies, outbound calls only to the email providers it supports and Cloudflare
  Turnstile. It is a native plugin with full access to the site, published 2026-11-10 by one
  maintainer, so upgrades go through a human gate.
- **Wiring:** `astro.config.mjs` registers the plugin and its public routes under
  `/newsletter` (subscribe, confirm, unsubscribe, preferences, tracking, web archive).
  `src/worker.ts` imports `src/newsletter.ts`, which calls `configureNewsletter({ transport })`
  so web requests and the per-minute cron both send through Loops. The site's subscribe
  forms post to `/newsletter/subscribe`.
- **Why the API, not smtp.loops.so:** Loops SMTP only relays a JSON payload naming a
  transactional template; it can't carry the plugin's MIME email. The transport sends that
  same payload over the API with the same Loops key.
- **Secrets:** `LOOPS_API_KEY`, `LOOPS_TRANSACTIONAL_ID`, `NEWSLETTER_SECRET` (set on the
  Worker). Preflight checks the template is published with its variables; it sends nothing.

The Loops template has five data variables (set 2026-11-30): `subject`, `preview`,
`body` (the HTML issue), `unsubscribeUrl` and `from` (the sender address from Newsletter
settings, which must be on the domain verified in Loops).

### Risks to settle before the first real send (gate H5)

- **Does Loops render `body` as HTML?** Data variables are strings. If Loops escapes
  them, the issue shows raw tags. Check with the render endpoint
  (`POST /v1/email-messages/{id}/render`, sends nothing) once the template exists.
- **Loops policy:** transactional email is meant for one-to-one mail. Confirm with Loops that
  newsletter volume through transactional is allowed on this account.
- **One-click unsubscribe header:** the plugin sets `List-Unsubscribe`, but the Loops
  transactional API has no custom headers, so it is dropped. Gmail and Yahoo require it for
  bulk senders; the unsubscribe link in the body still works.
- **Bounces and complaints:** Loops webhooks don't match the plugin's webhook formats yet,
  so hard bounces must be synced from Loops before each send until a bridge exists.

## Scaffolding already in place

- `scripts/preflight.mjs`, `scripts/lib/env.mjs`: preflight and a `.env` loader that never prints values
- `scripts/verify/allowed-diffs.yaml`: register seeded with AD-001 to AD-007
- `.env.example`: variable names only
- `.gitignore`: `exports/`, `reports/`, raw baseline HTML and screenshots

## Notes for later work packages

- EmDash 1.6.0 and `@emdash-cms/cloudflare` 1.6.0 were published on 2026-11-22. The repo
  has no lockfile yet, so the first `pnpm install` with `^1.5.0` would resolve to 1.6.0.
  WP 1.2 should pin both to `1.6.0` exactly and commit the lockfile.
- The global pnpm is 9.1.2, but `packageManager` pins 11.9.0. Use
  `corepack enable` or `npx pnpm@11.9.0`.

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

Admin email (magic links, invites, recovery) stays on the SMTP relay. Only the Phase 3
newsletter moves: each post goes out as a Loops **transactional** email, sent once per
subscriber, instead of as a Loops campaign. Nothing here runs before gate H4.

### Flow (replaces WP 3.3)

1. **Build.** An editor publishes a post with `distribution` set to email or both. The
   in-process plugin (`src/plugins/loops.ts`) converts the Portable Text to LMX, uploads
   images through the Loops Uploads API and creates one transactional email for the post:
   `POST /v1/transactional-emails`, then sets subject, preview text, sender and body on its
   draft message (`POST /v1/email-messages/{id}`). It stores the ID in the post's
   `loops_transactional_id` field, which replaces `loops_campaign_id`. Editing the post
   updates the same draft, and the plugin never touches an email that has started sending.
2. **Review.** An editor reviews the draft in Loops, sends a preview to the seed inboxes
   and presses Publish. Publishing sends nothing.
3. **Send.** A person runs `pnpm newsletter:send <post-slug>`. It walks the site's own roster
   of subscribed contacts and calls `POST /v1/transactional` once per recipient, with
   `addToAudience: false`, data variables `unsubscribeUrl` (and `firstName` if the template
   uses it), and `Idempotency-Key` = hash(post ID + address). It writes a ledger, so a
   re-run resumes and never double-sends. It also backs off on HTTP 429. A send to anyone
   outside `@example.com` and `@test.com` needs the human gate, like any send.

### Why the site needs its own roster

- The Loops API has no "list the contacts on a list" endpoint, and a transactional send
  ignores Loops' subscribed flag. So the site keeps a `newsletter_subscribers` table in D1
  (email, status, source, signup page, UTM, tier, timestamps). That table, not Loops,
  decides who gets each send.
- **Signups** (WP 3.2) write the roster row and create or update the Loops contact on the list.
- **Subscriber import** (WP 3.4) loads the roster from the beehiiv export. Unsubscribes
  and the 155 suppressions go in as `unsubscribed` and are never sent to.
- **Unsubscribe:** every email links to `/unsubscribe?e=<email>&t=<HMAC>`, signed with
  `NEWSLETTER_UNSUBSCRIBE_SECRET`. It marks the roster row unsubscribed and sets
  `subscribed: false` on the Loops contact.
- **Loops webhooks** go to `/api/loops/webhook`, verified with `LOOPS_WEBHOOK_SECRET`.
  Unsubscribes, hard bounces and spam complaints mark the roster row so it is never mailed again.

### Changes to checks

- **C12:** compare the rendered transactional email (`POST /v1/email-messages/{id}/render`
  with test data variables) against the baseline `free_email_content`. A re-publish keeps
  one transactional ID.
- **C13:** reconcile the D1 roster as well as the Loops audience. Roster `subscribed` must
  equal beehiiv active, and every unsubscribed or suppressed address must be excluded.
- **New C16, send safety:** a dry run of `newsletter:send` against the roster must
  select 0 unsubscribed, suppressed, bounced or complained addresses, and its count must
  equal roster `subscribed`.

### Risks to confirm at H5, before the first real send

- **Loops policy:** Loops intends transactional email for one-to-one messages, not
  newsletters. Confirm with Loops that bulk newsletter sends through transactional are
  allowed on this account, or the account may be restricted.
- **Gmail and Yahoo bulk-sender rules** require a one-click `List-Unsubscribe` header.
  Campaigns add it; a transactional email may not. Check a real test send's headers. If the
  header is missing, expect deliverability to suffer above about 5,000 emails a day.
- **Throughput:** one API call per recipient. Size the send time from the roster count
  and Loops' rate limit, and run the sender from a script or queue, not the save request.
- **Analytics:** per-post open and click stats come from the transactional email's
  metrics endpoint, not campaign reports, so the ramp gates read from there.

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

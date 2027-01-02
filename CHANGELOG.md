# Changelog

All notable changes to the Marine Video Portal. Dates are UTC, matching the
commit history (`git log --oneline`).

## 2027-01-02 — Courses, groups, handouts, listening, languages, AI answers and backups

- **Ten features, built the same way in all three portals** (`lib/features`, `components/features`): handouts beside the
  player; speakers and topics; courses with quizzes and certificates; group pages with a leader's note and discussion;
  live chat, reminders, calendar entries and recordings; weekly encrypted backups; Ask the library and summary drafts
  (Claude, answering only from transcripts the asker may watch); listening with the screen off, saving for offline and
  MP3 podcast episodes; a big-screen page; and the viewer's side in Spanish, French, Portuguese and Simplified Chinese.
- **Everything is off or hidden until it is set up or used**, except languages, which follow the viewer's browser. New
  settings are in the README under "File storage, backups, audio, AI and Android".
- **The daily job is now `/api/cron/daily`** in place of `/api/cron/digest`; `vercel.json` schedules it, nothing to do.
- **Tests**: every new route runs in `features.redis.test.js` against a real redis-server; `languages.test.js` checks that
  each language covers every phrase.

## 2027-01-01 — Series, notes, live events, weekly email and staff tools

- **Thirteen features, built the same way in all three portals** (`lib/features`, `components/features`; what differs
  is in `lib/portal.js`): search results that open at the moment something is said; series with "Up next"; replies,
  reports and a staff list for comments; private timestamped notes; a weekly email; Bible passages from transcripts;
  clip links; transcript correction; a drop-off chart; CSV exports; backup and restore; required viewing with a report;
  and live events. Staff find theirs in the new **Tools** tab.
- **Nothing changes until it is used**: with no series, event or required viewing set up, the homepage is as it was.
  The weekly email is offered only with email and `CRON_SECRET` set up.
- **Tests**: `features.test.js` covers the rules; `features.redis.test.js` runs every new route through the real access
  rules, the real Upstash client and a real redis-server.

## 2027-01-01 — Caption sanitizer in one pass (CodeQL #8)

- **`lib/captions.js` strips cue markup and stray brackets in a single replace.** The old two-step strip (tags, then
  every remaining `<`/`>`) was already complete, but CodeQL's incomplete-multi-character-sanitization rule reads one
  replace at a time and flagged the first. One pass with `TAG_OR_BRACKET` gives identical output (checked against the
  old version on 200,000 random bracket-heavy strings; the existing `<script` tests are unchanged and pass).

## 2027-01-01 — Last glob/minimatch alerts cleared

- **`overrides` gives Sentry's bundler plugin a patched glob.** `@sentry/bundler-plugins` requires glob ^13 (and Sentry
  11 still ^14), and no 13.x or 14.x release is patched, so the glob and minimatch alerts could not be fixed within
  range. `package.json` now overrides glob to ^15.0.21 for that package alone, which brings minimatch 11.0.33. The
  plugin uses glob in one place (`globFiles`: `glob(patterns, { absolute, nodir, root })`, collecting build output
  for source-map upload); glob 15 keeps that call, and it returns the same files as glob 13 for Sentry's own patterns.
  `npm audit` reports 0 vulnerabilities. **Remove the override** once Sentry's own range reaches a patched glob.

## 2027-01-01 — Dependabot alerts cleared

- **Lockfile moved past the open Dependabot alerts** where a fix exists within range: vite 8.3.4 → 8.4.6 (dev server
  remote code execution), cross-spawn → 7.1.2 (Windows command and argument injection), js-yaml → 4.4.0, semver
  6.3.2 / 7.8.6, terser → 5.51.4, zod → 4.6.7 and @vitest/mocker → 4.1.12. `package.json` minimums raised to
  `next` ^16.5.3 and `@sentry/nextjs` ^10.78.3: `npm audit fix` otherwise trades Sentry back to 10.76.1, inside the
  tunnel-route bypass it was just moved past. **Still open:** the `glob`/`minimatch` alerts. Sentry's bundler plugin
  requires glob ^13, which has no patched release, and the only fix npm offers is that same Sentry downgrade; the plugin
  runs at build time and never handles a request.

## 2027-01-01 — Next.js 16.5.3 and Sentry 10.78.3 for new critical advisories

- **Locked dependencies moved past two critical advisories.** Next.js 16.4.0 → 16.5.3 (unauthenticated remote code
  execution in image optimization with SVGs, GHSA-2464-fhr4-w9xw, and in `use cache` functions, GHSA-673q-mjm6-r5xr;
  plus a Server Actions denial of service, GHSA-p3m5-59mp-jv5r) and @sentry/nextjs 10.75.0 → 10.78.3 (middleware bypass
  through the tunnel route, GHSA-mchm-gjx6-7h55). `package-lock.json` only. The moderate advisories left (`glob`,
  `minimatch`, `semver`, `terser`) all reach production dependencies only through Sentry's build-time bundler plugin.

## 2026-10-11 — Viewer managers can remove comments

- **Every role that can manage viewers can now remove any viewer's comment.** It is granted once, the first time
  someone with staff access opens the admin page or the Roles tab after this deploy, and the Activity log says which
  roles got it. Taking it off a role afterwards sticks.

## 2026-10-11 — Removing a viewer deletes their data

- **Removing a viewer deletes what was recorded about them**: their watch history, saved list, votes and comments on
  every video. Their votes are taken back out of the totals in the same Redis script that deletes them. The data goes
  before their access, so if anything fails they stay on the list and the removal can be tried again; the confirmation
  says so before you click. An `ADMIN_EMAILS` owner's data is kept, since the list doesn't decide their access. The
  activity log records how many votes and comments went.

## 2026-10-11 — Next.js 16.4.0 for three security advisories

- **Locked dependencies moved past three new advisories.** Next.js 16.3.5 → 16.4.0 (a critical
  server-side request forgery in image optimization, GHSA-cjq9-62q9-8jv4), sharp → 0.35.5 (its bundled
  librsvg, GHSA-wq5f-xc86-pv6w) and source-map-js → 1.2.2 (an event-loop denial of service,
  GHSA-68fv-2mgg-jv7q). `package-lock.json` only; `npm audit --omit=dev` now reports nothing. The
  remaining `braces` advisory is in development tooling and needs a breaking upgrade, so it is left.

## 2026-09-25 — Staff limited to certain groups

- **Group limits for staff.** With group content gating on, a person's roles can be limited to certain
  groups (Roles tab → "Limit to certain groups"). Their capabilities then reach only those groups, their
  members, and the videos those groups grant; in the library they see what their groups see. They upload
  into their groups, delete only videos no other group can see, add new viewers straight into one of
  their groups, and change who is in their groups. Settings, roles, the activity log and broadcasts are
  never available with a limit, and neither are the library-wide controls (collections, the homepage
  order, public links, a group itself). Owners can't be limited, and a limit whose groups are all deleted
  means no groups — never the whole portal. Routes that need to know who is asking now use
  `requireActor`, which returns the resolved actor rather than the email.

## 2026-09-24 — Bounded watch progress; delete forgets everything about a video

- **Watch progress had no bounds.** `POST /api/progress` took any string up to
  100 characters as a video id with no rate limit, so a signed-in viewer could
  grow their own progress record without end. It now takes only a
  video-id-shaped value, is rate-limited (300 per 10 minutes — the player
  saves every few seconds), and each viewer's record holds at most 1,000
  videos: a new video at the cap drops the least recently watched
  (`lib/progress.js`, `lib/progressStore.js`). Normal saves are one Redis
  command.
- **Deleting a video left its watermark setting and its private invite list
  behind.** `forgetVideo` (used by both delete paths) now clears both.

## 2026-09-24 — Access-request queue fix

- **Fix: the Viewers tab's "Pending access requests" queue never loaded.**
  Since it was added (2026-08-31) its loader and its Approve / Dismiss
  handlers sat inside a different component (`AddViewersByTag`), where the
  state they set does not exist; the errors were swallowed, so the queue was
  always empty and requests could only be approved by adding the address by
  hand. They now live in the Viewers tab. Request emails and pushes were
  unaffected.
- Lint now checks page and component code for undefined names too (it
  covered only server code), so the same mistake fails lint.

## Unreleased — The whole library, not the newest 100

Every list that means "the library" asked bunny for one page of 100 and
stopped. Now read in full (`lib/videoLibrary.js`, up to 1,000 videos):

- **Admin Videos tab** — lists every video, so older ones can be renamed,
  scheduled and transcribed again; says so if the library is larger than it
  can show.
- **Analytics** — total views, most-watched and the video count cover the
  whole library.
- **Homepage and podcast feed** — a viewer's groups, publish windows and the
  custom order are applied before the list is cut, so a group granted an
  older collection no longer sees an empty homepage or feed, and a homepage
  count above 100 is honoured.
- **Reordering** a library of more than 500 videos no longer fails silently.
- **Search** says so when bunny matched more titles than one page returns.
- **Fix:** the transcript search box had no border (it used a colour variable
  that did not exist).

## 2026-09-24 — Search, scheduling, transcripts, comments (#26)

**Deploy note:** set `CRON_SECRET` (16+ random characters) in Vercel to switch
on the scheduled transcript collector. Without it `/api/cron/transcripts`
answers 404, and transcripts are still collected when an admin opens the
Videos tab. The schedule in the new `vercel.json` is daily, because Vercel's
Hobby plan refuses anything more frequent; on Pro it can be `*/15 * * * *`.
No data migration.

- **Comments under videos.** Anyone who can watch a video can read and add
  comments; a comment appears at once. Other viewers see the author's account
  name, never their email. An author can delete their own; an owner or the new
  **Remove any viewer's comment** capability (`comments.manage`) can remove
  anyone's, audited. Gated like watching, rate limited 30 an hour, capped at
  500 per video, and on the deny-by-default route-guard list.
- **Per-group publish windows** (early or extended access for a group; they
  only ever add time) and **repeating weekly windows** ("Sundays
  09:00–13:00", in the zone the rule was saved in).
- **Search by passage** in notes **and titles**: bunny searches titles as plain
  text, so for a query that is a passage the route reads every title (up to
  1,000) and matches it. **Browse by book** counts titles too, and the watch
  page's passage links read the title.
- **Search by word form** in notes ("baptism" finds "baptized"), **search in
  every transcript language** (translations matched inside Redis, ids only),
  and a search cut short now says so.
- **Scheduled transcript collection** (`/api/cron/transcripts`); a queued job
  now waits three days, not one, before being given up.
- **Link to a moment** (`?t=`), **choosing groups at upload**, **podcast episode
  artwork**, an **admin-set app icon** (also on push notifications), and atomic
  **ratings** with a recount.
- **Fixed:** the schedule editor sent the typed date text, which the server
  read as UTC — an admin in California typing 09:00 got 02:00 their time.
  Dates are now converted in the browser.
- **Fixed:** the bulk delete cleared none of a video's stored data (schedule,
  chapters, notes, transcript, public flag, rating totals). Both delete paths
  now share `lib/videoCleanup.js`, which also removes comments.
- **Fixed:** deleting a collection now also clears it from the group scopes
  that granted it.

## 2026-09-19 — Transcripts, My List, AI chapter suggestions, ratings, group membership (#25)

- **Transcripts** from bunny.net's Transcribe AI under the player, with
  clickable timestamps. The route returns the text, never the caption URL.
- **My List**, a per-viewer saved queue.
- **AI chapter suggestions** that propose but never write.
- **Rating a video** (👍 / 👎): a viewer sees only their own vote; totals go to
  staff.
- **Group membership is gated on `viewers.read`.** Member addresses and the
  whole email → groups map were going to any holder of `groups.manage`, and
  membership could be written for an address with no account.
- **Fixed:** the caption sanitizer let an unterminated tag survive one pass.

## 2026-09-19 — Strict request-parameter readers (#24)

- **`lib/params.js` ported from fable-video** and adopted in nine admin call
  sites. The checks it replaces let wrong types through: `String(x || '')`
  accepts `true` and `{}`, and `String(['abcdef1234'])` passes a guid regex.
  Wrong-typed values are now rejected, not coerced.

## 2026-09-17/18 — Pre-paint palette hardening (#22, #23)

- The pre-paint theme script now checks each cached colour is 6-digit hex
  before applying it, instead of trusting localStorage.
- The constants interpolated into that inline script are escaped with
  `jsLiteral()`: `JSON.stringify` alone leaves `</script>` and U+2028/U+2029
  able to break out. Nothing was exploitable (both values are constants); the
  same pattern drew CodeQL alert #7 in fable-video.

## 2026-09-17 — Security audit fixes

- **`/api/share-event` was returning 500 to every authenticated caller.** The
  handler called `normalizeEmail` without importing it, so it threw a
  ReferenceError immediately after the recipient check — share playback
  analytics (`plays`, `furthestPercent`, `completedAt`) have never recorded.
  The throw preceded every write, so it failed closed and nothing was
  mis-authorized. Lint did not catch it because `eslint-config-next` leaves
  `no-undef` off for plain JS, and `routeGuards.test.js` only exercises the
  anonymous path, which 401s before reaching the call.
- **`no-undef` is now an error for `lib/**` and `pages/api/**`**
  (`eslint.config.mjs`), which is the durable half of that fix. Scoped to
  server code, whose globals are enumerable; browser code would need the DOM
  global list. Negative control recorded in the config comment and executed.
- **Role assignment no longer widens who can watch.** `lib/guard.js` derives
  viewer approval from holding any capability, so assigning a role also handed
  the target the private library — the thing `viewers.manage` gates. The
  subset rule could not see it: the actor really does hold the capability they
  are passing on. `assignmentNeedsViewerManage` (`lib/capabilities.js`, 6 new
  tests) now additionally requires `viewers.manage` to give a first role to
  someone who cannot already see the library. Owners, role removal, and
  re-assignment to an already-approved user are all unaffected.
- **Baseline security headers** (`next.config.js`): `X-Frame-Options: DENY` and
  CSP `frame-ancestors 'none'` — `/admin` has one-click destructive actions and
  was framable by any origin — plus `nosniff`, `Referrer-Policy:
  strict-origin-when-cross-origin` (NOT `no-referrer`: Bunny thumbnail hotlink
  protection reads the Referer) and a `Permissions-Policy`. Deliberately not a
  full script CSP: the pre-paint theme script and Next's bootstrap are inline
  and would need nonces. No HSTS — Vercel sets it, and a wrong one is cached by
  browsers.
- **`package-lock.json` refreshed**, moving `next` 16.3.0 → 16.3.5 within the
  existing `^16.3.0` range. The committed lockfile was holding the tree at a
  release covered by two unauthenticated-RCE advisories
  (`GHSA-2xp9-vwfh-vxw4`, `GHSA-p293-qw3h-jr36`) plus high-severity `fast-uri`,
  `js-yaml`, `nanoid` and `sharp` findings. `npm audit`: 7 vulnerabilities
  (1 critical, 4 high, 2 moderate) → **0**. Neither RCE was reachable here (no
  `next/image` anywhere, Linux hosting), but the range already allowed the fix.

## 2026-09-13 — Chapters, notes, public videos, podcast feed, request alerts

Five features for a portal whose videos are 60-90 minute service recordings.

- **Chapters** (`lib/chapters.js` + `lib/chaptersStore.js`): timestamps that
  seek. Parsed from one `24:15 Sermon` per line, sorted by time on save, with
  unusable lines reported back by line number and reason instead of dropped.
  The list lives inside ResumablePlayer, which owns the player.js instance, and
  only becomes clickable once the player reports ready — a player that never
  loads leaves readable text, not dead buttons.
- **Notes** (`lib/notes.js` + `lib/notesStore.js`): searchable free text per
  video. Search is a UNION — Bunny keeps running the title search across the
  whole library, and note matches are added by id, capped at 25. Replacing the
  Bunny search with local filtering would have silently regressed search for
  any library over 100 videos. Access is unaffected: every candidate goes
  through the same isPlayable -> group scope -> publish window pipeline.
- **Public videos** (`lib/publicVideos.js`, `lib/publicWatch.js`): a separate
  `/watch/public/[id]` route, default deny, store fails CLOSED. Publish window
  and viewer geo whitelist still apply; groups and watermark deliberately do
  not. No library leak, no progress tracking, signed time-limited embed. The
  invite-only gates were not touched.
- **Podcast feed** (`lib/podcast.js` + `lib/podcastStore.js`): per-subscriber
  token, RSS 2.0 + iTunes, `itunes:block` so it can never be listed. Bunny has
  NO audio-only rendition, so enclosures are the lowest MP4 rendition and the
  UI says so. Access re-checked every fetch; removing a viewer revokes the
  token; every refusal is the same 404 so the route cannot be used to test
  tokens.
- **Access-request notifications**: addressed by capability
  (`emailsWithCapability`), only on a genuinely new request, best-effort in
  both directions.

Verified rather than assumed:

- Both new unauthenticated surfaces were loaded SIGNED OUT against a dev
  server. `/watch/public/<guid>` and `/api/feed/<token>` each return 404 from
  their own code while `/`, `/admin`, `/watch/<guid>` and `/activity` all 307
  to `/auth/login`. **No `middleware.js` matcher change was needed** and none
  was made.
- `lib/bunny.js` gained `signedCdnUrl` for arbitrary CDN paths; the diff is 31
  insertions and **0 deletions**, so the three signing helpers are byte
  identical. `thumbnailUrl` was deliberately NOT refactored to share the code.
  A test re-derives the CDN formula independently with `node:crypto` so drift
  in either copy fails a test rather than becoming an opaque 403.

Two defects found by the acceptance tests, both fixed:

- The access-request notifier was fired with `.catch()` alone, which only
  handles a rejected promise. A synchronous throw would have propagated into
  the requester's response and failed the submission.
- `normalizeNote` clamped length but did not strip control characters, so C0/C1
  controls, zero-width joiners and a BOM survived into notification bodies and
  the audit log.

`ResumablePlayer` gained `trackProgress`, set false on the public route — an
anonymous visitor has no email to key history against, and without it the
player would have fired 401s at a guarded endpoint.

New Redis keys: `chapters`, `notes`, `public-videos`, `feed-token:<token>`,
`feed-token-by-email:<email>`. Suite grew 260 to 352 tests across 23 files.

## 2026-09-03 — Installed apps pick up a site rename

Follow-up to the entry below, which shipped with a caveat: an already-installed
PWA kept the name it had at install. Two caches were pinning it; both are fixed.

- **Service worker** (`public/sw.js`): `/manifest.webmanifest` sat in a
  cache-first allowlist, so an installed app served its install-time manifest
  indefinitely. The allowlist is now split — icons stay cache-first (immutable
  per deploy), the manifest is **network-first with the cached copy as offline
  fallback**, and a successful fetch refreshes that copy so even the fallback
  follows renames. `CACHE` bumped to `pvp-static-v2`; the existing activate
  handler deletes non-current caches, which is what evicts manifests stored
  under the old rule.
- **HTTP cache** (`pages/api/manifest.js`): `max-age=300` was a second, smaller
  pin. Now `max-age=0, must-revalidate` — the response is tiny and fetched
  rarely, and the name behind it can change at any moment with no redeploy.
- **Honest limit, unchanged by any of this:** serving a fresh manifest is all
  the app controls. Whether an *installed* app's displayed name updates is the
  browser/OS's decision — promptly on Chrome desktop, up to about a day for an
  Android WebAPK, and not until the app is re-added on iOS. The admin UI says so
  rather than implying it is instant everywhere.
- Invariant I8 re-stated to cover two strategies instead of one. Its intent is
  unchanged and still holds: no authed page, no API response carrying user data,
  and no video is ever cached — the manifest is public branding, and it is now
  the less cached of the two asset classes, not the more.

## 2026-09-03 — Adjustable site name

- The portal's display name is now an admin setting (`/admin` → Settings)
  rather than a string hardcoded in five places. Stored in Redis
  (`settings:siteName`), live-editable with no redeploy, blank resets to the
  default.
- Applies to the app shell header, the recipient-facing share/bundle shell, the
  browser tab title, and the PWA manifest.
- **Resolved server-side**, unlike the palette. The palette can be applied after
  paint because it only sets CSS variables; a name is rendered text, so a
  client-side fetch would either flash the default or disagree with the
  server-rendered HTML and trip a hydration mismatch. Delivered through page
  props by a `withSiteName` wrapper composed inside `withMonitorPage` — one
  place, so every exit branch of every page is covered (the pages have many
  between them: unverified, geo-blocked, not approved, share gone/mismatch/
  blocked) and the Query Monitor still counts the read. Redirects and notFound
  carry no props and cost no read.
- `lib/siteName.js` is pure and `lib/siteNameStore.js` holds the Redis access,
  the same split as `capabilities.js`/`roles.js` and `schedule.js`/
  `scheduleStore.js` — the shells reference the pure module during render, so it
  must not drag `lib/redis` into the browser bundle.
- The PWA manifest is now generated by `pages/api/manifest.js` but **keeps its
  original `/manifest.webmanifest` URL** via a rewrite, so `public/sw.js`'s
  asset allowlist and `middleware.js`'s static-asset exclusion need no changes
  and the route stays public and pre-login exactly as the static file was.
  (This shipped with a service-worker staleness caveat, fixed the same day —
  see the entry above.)
- The service worker's push fallback title was de-branded to "New notification".
  It is unreachable in practice (both senders always supply a title), but it was
  the last place a rename would have left the old name behind.
- New Redis key: `settings:siteName`. New public route: `/api/manifest`, pinned
  in the guard suite alongside `GET /api/theme`. Suite grew 247 → 260 tests.

## 2026-08-31 — Email verification, access requests, scheduling, guard tests

- **`email_verified` enforcement** (`lib/auth.js` `trustedEmail`), the project's
  longest-standing security gap. A session whose claim is not boolean `true` is
  treated as not signed in. The `!== true` shape is the point: absent, `false`,
  and the string `"true"` all deny. Wired at all 8 sites that read the claim —
  the `lib/guard.js` chokepoint (covering every API route), `pages/index.js`,
  `pages/admin.js`, `pages/watch/[id].js`, `pages/activity.js`,
  `pages/s/[id].js`, `pages/b/[id].js`, `pages/api/share-event.js`. The
  campaign document predates the last three; they were found by re-running its
  Phase 0 greps rather than trusting its file list.
- Share and bundle recipients are enforced too, by explicit decision: they are
  the users least likely to have verified emails, which is exactly why an
  exemption would leave a forged unverified session able to match a link's
  recipient. Unverified users get a "verify your email" notice, not a login
  redirect, which would loop for an already-signed-in user.
- Enforcement is **off unless `REQUIRE_EMAIL_VERIFIED=1`**. No code in this repo
  can prove a given Auth0 tenant emits the claim, and enabling it blind would
  lock out every user including every owner, with no admin UI left to fix it.
  Confirm on a preview (`/auth/profile`), then turn it on. Unset is a staging
  position, not a resting place.
- **Self-serve access requests**: `pages/api/request-access.js` — the one route
  deliberately reachable by a signed-in, unapproved user. It grants nothing;
  the most it can do is queue the caller's own address. Rate-limited 3/hour per
  email, queue capped at 200, repeat requests idempotent. Admins work the queue
  from the top of the Viewers tab (approve, optionally assigning groups in the
  same click, or dismiss), both audit-logged, with a best-effort owner email
  that is inert without `RESEND_API_KEY`.
- **Scheduled publish/expiry**: per-video windows in `lib/schedule.js` (pure) +
  `lib/scheduleStore.js` (Redis), enforced at both `/api/videos` and the
  `/watch/[id]` GSSP, staff bypassing. Documented honestly as a publishing
  convenience rather than an embargo: it fails OPEN, because blanking the
  library on a Redis blip is the availability failure the architecture contract
  rules out, and the video is behind the viewer gate regardless.
- The pure/store split exists because the admin Videos tab calls `windowState()`
  during render; a single module importing `lib/redis` pulled `lib/monitor` and
  then `node:async_hooks` into the browser bundle and failed the client build.
  Mirrors the existing `capabilities.js` / `roles.js` split.
- **Route-handler denial tests** (`lib/__tests__/routeGuards.test.js`): every
  guarded route called with every method, asserting an anonymous caller can only
  ever be refused (401/403/405) — never 200, never 500. Deliberately no
  route→method table, which would drift and quietly stop testing anything. The
  negative control was run: deleting a `requireCapability` call makes the suite
  report `admin/audit answered 200 to an anonymous GET`. Vitest's include
  pattern already covers this file; no config change was needed.
- New Redis keys: `access-requests`, `schedule`. New env var:
  `REQUIRE_EMAIL_VERIFIED`. Suite grew 168 → 247 tests across 17 files.

## 2026-08-30 — Capability-based roles and viewer groups

- **Roles**: admin access is no longer a binary env-var check. A fixed catalog
  of 13 capabilities (`lib/capabilities.js`) is grouped into admin-defined
  roles stored in Redis and assigned per email from a new `/admin` → Roles tab
  (`pages/api/admin/roles.js`, `lib/roles.js`).
- Every one of the 19 previously `requireAdmin`-guarded routes (18 under
  `pages/api/admin/` plus `POST /api/theme`) now calls `requireCapability` with
  the capability it needs; routes whose read and write halves differ in
  privilege pick per method (e.g. `videos.read` for `GET /api/admin/videos`,
  `videos.manage` for `PUT`/`DELETE`). `requireAdmin` is gone — replacing it
  outright means a route that was missed fails to compile rather than silently
  keeping a wider gate.
- Three security properties, each unit-tested: `ADMIN_EMAILS` accounts are
  **owners** holding the whole catalog, resolved from the env var with no Redis
  read (no stored data or Redis outage can demote them); every other caller's
  capabilities **fail closed** to none; and the **no-escalation rule** lets an
  actor create, edit, delete or assign only roles whose capabilities are a
  subset of their own, so a delegated `roles.manage` can pass on what its
  holder has and nothing more. Capability strings outside the catalog grant
  nothing even if written straight into Redis.
- **Groups**: named groups of viewers with member lists and an optional content
  scope (collections and/or individual videos), managed from a new Groups tab
  (`pages/api/admin/groups.js`, `lib/groups.js`). Distinct from viewer tags,
  which stay free-text labels for picking share recipients.
- **Group content gating is opt-in and inert by default**, per the
  optional-features-stay-inert rule: with `GROUP_CONTENT_GATING` unset nothing
  about any viewer's library changes. Set to `1`, a member sees the union of
  their groups' collections and videos, enforced at all three points that have
  to agree — `/api/videos`, `/api/collections` and the `/watch/[id]` GSSP —
  since filtering the list without gating direct URLs would not be a gate.
  Groups restrict rather than grant: a group scoped to nothing grants nothing.
  Viewers in no group are governed by a live `groupDefaultAccess` setting that
  defaults to the whole library, so enabling the flag never silently blanks an
  audience. Owners and role-holders bypass gating; share links are never gated.
- The approval decision behind `/`, `/watch/[id]` and `requireViewer` moved
  into one shared `viewerAccessFor` helper so the three copies cannot drift.
  Ordering is unchanged for the common case: an approved viewer with gating off
  still costs exactly the one Redis read it always did.
- Removing a viewer now also clears their role assignments and group
  memberships, matching the existing tag/last-seen cleanup.
- New Redis keys: `roles`, `user:roles`, `groups`, `user:groups`,
  `settings:groupDefaultAccess`. New tests: `lib/__tests__/capabilities.test.js`
  and `lib/__tests__/groups.test.js` (41 cases, including a negative control
  that a `roles.manage` holder cannot grant a capability they lack).

## 2026-07-30 — Query Monitor performance panel

- **Opt-in performance widget** for signed-in users, gated entirely behind a
  new server-side `QUERY_MONITOR_ENABLED` env var — inert (no instrumentation
  overhead, `/api/monitor` 404s) unless explicitly turned on.
- Shows Redis query count/time, outbound bunny.net/Resend/web-push call
  count/time, SSR cost, client render time, process memory/uptime, and a
  per-request breakdown.
- `lib/monitor.js` (`AsyncLocalStorage`-based per-request store),
  `lib/redis.js` (transparent timing `Proxy` around the Redis client, so
  every existing call site is instrumented with no edits), `lib/monitorClient.js`
  (browser-safe call log installed at module-evaluation time so it can't race
  other components' data-fetching effects), and `components/QueryMonitor.js`
  (the widget, mounted in `_app.js`). All API routes wrapped with
  `withMonitorApi`, all `getServerSideProps` pages wrapped with `withMonitorPage`.

## 2026-07-26 — Multiple recipients per Share, add-by-tag, and viewer tags/groups

- **Regular Share now accepts multiple recipients** in one submission (was
  previously one email per Share, unlike Bulk Share) — each recipient still
  gets their own independently-revocable share link.
- **`components/EmailTagInput.js`** — a reusable multi-email entry control
  (type or paste, comma/space/newline-separated, each becomes a removable
  chip), used in both the Share form and the Private list panel.
- **Viewer tags/groups** — approved viewers can be tagged (e.g. "Team A") for
  bulk edit and quick recipient lookup (`lib/viewerTags.js`, new
  `fable2:viewer:tags` hash). The Viewers tab gets inline tag chips,
  multi-select bulk tagging, and a filter-by-tag dropdown; both Share and
  Bulk Share forms gain an "add viewers by tag" picker to target a group
  instead of pasting emails.
- **Collections get a "Share" button** that pre-selects every video in the
  collection and opens the existing bulk-share flow — no new backend needed.

## 2026-07-25/26 — Private list: persistent per-video invite management

- **Private list** — each video gets a "Private list" button opening a
  persistent, editable invite list, distinct from one-off Share/Bulk Share
  links. Adding an email creates a share (and optionally notifies) only for
  recipients not already tracked by the list; removing one revokes exactly
  the share the list itself created.
- Tracked as its own Redis hash per video (`lib/privateList.js`, email →
  the shareId it created) rather than derived by filtering the Shares tab's
  data — the earlier filter-based approach let a regular Share to the same
  video+email get miscounted as "already on the list," and removing that
  entry could revoke a share the list never created. A tracked entry whose
  share was later revoked/expired by other means self-heals on next read.
- Shares created via the Private list are tagged `viaPrivateList: true` and
  shown with a "via Private list" marker in the Shares tab, so it's clear
  which row is which.
- Fixed a bug where the list read `share.id` off a value that never carried
  it, causing every add to track `email → undefined` and clobber a single
  shared `fable2:share:undefined` Redis key across *all* videos — the root
  cause of Private-list state appearing to leak between unrelated videos.
  Caught and now guarded by an end-to-end test against a fake in-memory
  Redis (`lib/__tests__/privateList.test.js`).

## 2026-07-24 — Fix geo enforcement toggle never persisting across reload

- `settingOn()` compared a stored Redis value to the string `'1'`, but
  Upstash's REST client auto-deserializes JSON-looking strings, so a stored
  `'1'` came back as the number `1` — the strict comparison always failed.
  `geoEnforcementOn()`/`adminGeoEnforcementOn()` read back `false` right
  after being saved as `true`, so the enforcement checkbox reverted on
  reload and neither geo whitelist ever actually gated anything.

## 2026-07-23 — Garbage-collect stale shares and bundles

- Bundles now index their ids in a `bundles` Redis SET, mirroring the
  existing `shares` SET. A new `POST /api/admin/cleanup` route sweeps both
  indexes: shares whose record is finally gone past its grace window, and
  bundles whose every member share has since expired or been revoked (a
  bundle's `expiresAt` only ever moves forward, so an emptied bundle could
  otherwise sit around long after its last live item is gone). Exposed as a
  "Clean up stale items" action on the admin Shares tab.

## 2026-07-23 — Share/bundle Redis commands stay O(1) as share count grows

- **Batched share reads.** `lib/share.js` adds `loadShares(ids)`, a single
  `MGET` replacing what used to be one `GET` per id. At 1,000 shares this
  turns the admin Shares list (`GET /api/admin/shares`) from ~1,000+ Redis
  commands into ~4, regardless of how many shares exist.
- **Same fix applied everywhere the old one-GET-per-id pattern lived:**
  `activeSharesForEmail` (run on *every* share creation, previously rescanning
  the entire `shares` index with one GET per existing share) and
  `liveBundleItems` (every `/b/[id]` bundle page view) in `lib/bundle.js` now
  both batch through `loadShares` too. Bunny video-title lookups are also
  deduped to one call per unique `videoId` instead of one per item.
- **Bulk actions rebuilt on the same batched fetch.** `/api/admin/shares-bulk`
  now starts every action (`resend`, `revoke`, `unrevoke`, `delete`, `extend`)
  with one `MGET` for the whole selection instead of one `GET` per id
  (`revokeShares`, `unrevokeShares`, `purgeShares`, `resendShareEmails` in
  `lib/share.js`; `extendSharesAndBundle` in `lib/bundle.js`). Per-id `SET`s
  are still required for revoke/unrevoke/extend (each write is genuinely
  distinct — its own timestamp), but **bulk delete** collapses all the way to
  one multi-key `DEL` + one multi-member `SREM`, since every purge write is
  identical. Extending a bulk selection that spans one recipient's bundle
  now extends that bundle once, not once per selected member.
- **Two new bulk actions**, added alongside the optimization since they were
  previously single-link-only: **bulk un-revoke** and **bulk delete**
  (permanent — confirmed client-side, a not-yet-revoked link in the selection
  is reported failed rather than silently skipped).
- **Dropped a redundant Redis round-trip in `revokeShare`/the new
  `tagSharesBundle`:** both used to `TTL` a key before rewriting it with the
  same remaining time; `ttlSecondsFor(expiresAt)` is exactly that value,
  recomputed, so the extra read was pure overhead.
- Every bulk function keeps the "one bad id never aborts the rest" guarantee
  the old per-id `Promise.all` loop had, via a per-id `try/catch` around each
  write.

## 2026-07-23 — Admin geo-check bypass list

- **`ADMIN_GEO_BYPASS_EMAILS`** — comma-separated admin emails that always
  skip the admin geo check, regardless of country or the
  `ADMIN_GEO_WHITELIST` enforcement toggle. Checked first in
  `isGeoAllowed`/`isBypassedAdmin` (`lib/geo.js`) and short-circuits before
  the whitelist or enforcement toggle are even read, so it still works
  through a Redis outage. A standing safety net an admin arms *before*
  traveling — like the other geo env vars, it needs a redeploy to take
  effect, so it is not an in-the-moment fix.
- Shown read-only in `/admin` → Settings next to the admin geo whitelist,
  and returned from `GET /api/admin/settings` as `adminGeoBypassEmails`.
- Threaded through every `isGeoAllowed` call site (`lib/guard.js`, `/`,
  `/admin`, `/watch/[id]`, `/s/[id]`, `/b/[id]`), which now also pass the
  caller's email.

## 2026-07-22 — Geo location whitelisting for viewers and admins

- **Two independent, off-by-default geo whitelists** — `GEO_WHITELIST` for
  viewers (gates the homepage, `/watch/[id]`, and share/bundle links) and a
  separate `ADMIN_GEO_WHITELIST` for admins (gates `/admin` and every
  `/api/admin/*` route). Both are Vercel env vars, shown **read-only** in the
  admin Settings tab; only each whitelist's enforcement toggle is editable
  there (stored in Redis, off by default). Kept as two separate env vars
  specifically so a traveling admin is never blocked by the viewer
  whitelist, and — if the admin whitelist itself ever locks an admin out —
  it can still be fixed by editing `ADMIN_GEO_WHITELIST` directly in Vercel,
  with no dependency on `/admin` being reachable.
- Country is read from Vercel's edge-injected `x-vercel-ip-country` request
  header — no external geo-IP service, no added dependency or latency.
  `lib/geo.js` (`resolveGeoAccess`, `isGeoAllowed`).
- **Fails open**, unlike a true access-control guard: a missing/undetermined
  country or a Redis error while reading the enforcement toggle is
  *allowed*, not denied — the same "inert until configured, never
  half-breaks" contract as push/mail, so a geo-check hiccup never locks out
  the whole portal.
- Enforced in `lib/guard.js` (`requireAdmin`/`requireViewer`, covering all
  `/api/admin/*` and viewer API routes) and in each page's own
  `getServerSideProps` (`/`, `/watch/[id]`, `/admin`, `/s/[id]`, `/b/[id]`).
  Blocked users see a "Not available in your region" notice.

## 2026-07-22 — Share un-revoke/permanent-delete, persistent bundle link, viewer activity

- **Un-revoke** — undo an accidental revoke on a single share link: clears the
  revoked mark and restores exactly the expiry the link had before it was
  revoked, minting no new link/token. Kept deliberately separate from both
  Extend and Bulk Revoke — neither can double as an un-revoke, and undoing a
  revoke is treated as its own considered action (`lib/share.js`
  `unrevokeShare`, `PUT /api/admin/shares`).
- **Permanent delete** — once a link has been revoked, it can additionally be
  hard-deleted from Redis for good. Only ever available after a soft-revoke,
  so the irreversible step is always a deliberate second act on top of the
  reversible one (`lib/share.js` `purgeShare`,
  `DELETE /api/admin/shares?permanent=1`).
- **Persistent bundle-link button** — any share row belonging to a bundle now
  shows a durable "Bundle link" button (copies `/b/[id]`) alongside
  Resend/Extend/Revoke, instead of only surfacing once in the share-creation
  success toast.
- **Watch history / "my activity"** — a new nav-bar **Activity** link opens
  `/activity` for any signed-in approved viewer or admin. A viewer sees their
  own watch history (the same progress data as the homepage's "Continue
  watching," just as a full list); admins additionally get a dropdown to look
  up any approved viewer's history by email, via a new admin-only endpoint
  (`GET /api/admin/viewer-activity`, `requireAdmin`, restricted to approved
  viewers) that reads the same `progress:<email>` data `/api/progress` already
  reads for the caller's own session — no new tracking.

## 2026-07-21 — Viewer watermarking, per-video analytics, bulk video ops

- **Viewer watermark** — an optional overlay of the viewer's email on
  playback, for traceability, shown on both private share links (`/s/[id]`)
  and the regular library (`/watch/[id]`). Layered, most-specific-wins
  precedence: a per-share choice (Default/Always/Never, set in either share
  form) overrides a per-video choice (set per row in the Videos tab), which
  overrides the global default (Settings tab) — and an **exempted** viewer
  never sees a watermark regardless of any of the above. Pure precedence
  logic lives in `lib/watermark.js` (`resolveWatermark`), unit-tested for
  every override order. A watermark is a deterrence/traceability accessory,
  not access control: any Redis read behind it fails open (no watermark)
  rather than blocking or altering playback.
- **Per-video analytics** _(admin)_ — a collapsible panel per video in the
  Videos tab, and a "Share performance by video" list in the Analytics tab,
  both rolling up the per-share tracking that already exists: total shares,
  unique recipients, views, started, completed, completion rate, and average
  watched %. Computed client-side from the shares already loaded for the
  Shares tab (`lib/videoAnalytics.js`) — no new tracking, no new fetch. The
  rollup also captures each video's title from the share records themselves
  (already attached by the shares API), so it survives the video later being
  deleted from bunny.net.
- **Bulk video operations** _(admin)_ — multi-select videos in the Videos tab
  to bulk-delete or bulk-assign-to-collection, mirroring the existing
  bulk-share UX: every video is processed independently server-side, so one
  failure never aborts the rest of the batch, and per-video success/failure
  is reported. New `pages/api/admin/videos-bulk.js`.
- New Redis keys: `settings:watermarkDefault` (global boolean),
  `watermark:video` (hash, videoId → mode, only non-default entries),
  `watermark-exempt` (set of exempt viewer emails). `share:<id>` gained an
  optional `watermark` field (stored only when explicitly set to
  `always`/`never`).
- Extended: `pages/api/admin/settings.js` (watermark default + exemption
  add/remove), `pages/api/admin/videos.js` (GET returns `watermarkMode` per
  video; PUT accepts it as portal-only metadata, never sent to bunny.net),
  `pages/api/admin/share.js` / `bulk-share.js` (accept `watermark` on
  create), `lib/share.js` (`createShare` stores it additively), `pages/s/[id].js`
  / `pages/watch/[id].js` (resolve and pass to the player),
  `components/ResumablePlayer.js` (renders the overlay).

## 2026-07-21 — Bulk share actions, extend, and consolidated bundles

- **Bulk resend / bulk revoke / bulk extend** — multi-select any number of
  share links in the Shares tab and act on all of them in one click. Every
  link is processed independently; one bad or already-revoked link never
  aborts the rest of the batch, and success/failure is reported per link.
- **Extend** — a new action that pushes a link's expiry forward from *now*
  (not from its old expiry) without creating a new link/URL/token. Works on
  an already-expired-but-not-revoked link (the realistic "it lapsed, give me
  a few more days" case); refused outright on a revoked link, so it can never
  double as a silent un-revoke.
- **Consolidated bundle pages (`/b/[id]`)** — once a recipient has 2+
  currently-active shares, they get one page listing everything shared with
  them, gated exactly like an individual `/s/[id]` link. Every later
  notification for that recipient becomes one updated email pointing at the
  bundle instead of a new standalone email; their first-ever share still gets
  the plain single-link email. The bundle record is a pure grouping list of
  ids — every item's title/expiry/status is read live from its own share
  record on each view, so revoking or extending one item shows up instantly
  without touching the bundle itself. Extending a bundled item also extends
  its bundle so the bundle page can't lapse before a member it still owns.
- **Revoke is now a soft-delete.** A revoked link is marked `revokedAt`
  rather than deleted outright, so it stays visible in the admin list with a
  "Revoked" status instead of disappearing, and can never be extended.
- **Expiry is now a logical field, not raw Redis TTL.** `expiresAt` decides
  whether a link is usable; the underlying Redis record deliberately outlives
  that expiry by a 60-day grace window purely so "Extend" has something to
  act on. Every recipient-facing read path (`/s/[id]`, `/api/share-event`,
  `/b/[id]`) checks `expiresAt`/`revokedAt` explicitly rather than treating a
  present record as automatically usable.
- New Redis keys: `bundle:<id>` (grouping list) and `bundle-by-email:<email>`
  (lookup index, "one bundle per recipient"). `share:<id>` gained optional
  `revokedAt`, `bundleId` fields.
- New routes: `pages/b/[id].js`, `pages/api/admin/shares-bulk.js`. Extended:
  `pages/api/admin/share.js` (extend action), `pages/api/admin/shares.js`
  (status + bundleId on list, soft-delete on revoke).

## 2026-07-20 — Bulk video sharing, per-link view/playback tracking

- **Bulk share** — multi-select videos in the Videos tab and share all of
  them with several recipients in one action; every recipient × video pair
  gets its own independently-revocable link, one email per recipient.
- Share links now track **view count and last-viewed time** on every visit
  (previously only a single first-view timestamp).
- **Real playback signal** reported by the player itself via a new
  `/api/share-event` endpoint: play count, furthest-watched %, and a
  "Completed" badge — not just whether the page was opened.
- New: `lib/share.js` (shared create/clamp/base-URL helpers),
  `pages/api/admin/bulk-share.js`, `pages/api/share-event.js`.

## Earlier

Application code was built in four commits before this changelog started
(`741d980` initial build on Next.js 16 / React 19 / Auth0 v4, `9e5b086` pin
ESLint to 9.x, `d76a881` disable two lint rules, `6dd4351` rename the Redis
key prefix from `pvp:` to `fable2:`). See `git log --oneline` for the full
history and `.claude/skills/architecture-contract/SKILL.md` for the
load-bearing design decisions behind them.

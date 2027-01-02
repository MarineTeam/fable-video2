# Marine Video Portal — Features

Current as of **v2.4.0** (rebuilt on Next.js 16 / React 19 / Auth0 v4). Grouped by area; items marked _(admin)_ live in the `/admin` panel.

## Authentication & access control
- Login required for every page via Auth0 (v4 SDK; `/auth/*` routes mounted by middleware).
- Three-tier access: **owners** (the fixed `ADMIN_EMAILS` list), **role-holders** (capability-based staff, assigned live from `/admin` → Roles), and **approved viewers** (managed live, no redeploy needed).
- Logged-in users who aren't approved see a clear "not approved" message instead of any video data.
- **Server-side admin gate** — `/admin` resolves the caller's capabilities in `getServerSideProps` and redirects anyone holding none before any admin UI is sent; every `/api/admin/*` route also independently returns `403` unless the caller holds that route's capability.
- **Email verification enforcement** — `REQUIRE_EMAIL_VERIFIED=1` refuses any session whose `email_verified` claim
  is not boolean `true`, at all 8 sites that read the claim (the `lib/guard.js` chokepoint covering every API route,
  plus the homepage, `/admin`, `/watch/[id]`, `/activity`, `/s/[id]`, `/b/[id]` and `/api/share-event`). The check is
  `!== true` so absent/`false`/string claims all deny, and it fails closed. Share and bundle recipients are enforced
  too, by explicit decision. Unverified users see a "verify your email" notice instead of a login redirect. Off by
  default because a tenant that doesn't emit the claim would lock everyone out — verify on a preview first.
- **Self-serve access requests** — a signed-in but unapproved user can file exactly one pending request (with an
  optional note) from the "Not approved yet" card; repeats are an idempotent no-op, and it is rate-limited to 3/hour
  per address with the queue itself capped at 200. Admins see the queue at the top of the Viewers tab and approve
  (optionally assigning groups in the same click) or dismiss; both are audit-logged. Owners get a best-effort email
  when a request arrives, inert without `RESEND_API_KEY`. The route grants nothing by itself — the most it can do is
  add the caller's own address to a queue.
- **Capability-based roles** _(admin, Roles tab)_ — a fixed catalog of capabilities defined in code (`lib/capabilities.js`), grouped into admin-defined roles stored in Redis and assigned per email. Capabilities are per-route and, where read and write differ in privilege, per-method: `videos.read` sees the library while `videos.manage` renames and deletes; `shares.read` lists links while `shares.manage` mints and revokes them. Three properties are load-bearing and unit-tested: `ADMIN_EMAILS` accounts are **owners** who hold the whole catalog, resolved from the env var without reading Redis (so no stored data and no Redis outage can demote them, and changing the list still needs a redeploy); everyone else's capabilities **fail closed** to none if they can't be read; and the **no-escalation rule** means an actor may only create, edit, delete or assign a role whose capabilities are a subset of their own — `roles.manage` passes on what you already hold and nothing more. Because holding any capability also grants access to the library itself, giving someone their *first* role additionally requires `viewers.manage`, so `roles.manage` alone cannot be used to add a viewer. A capability string outside the catalog grants nothing even if written directly into Redis.
- Centralized identity logic in one shared helper (`lib/auth.js`), with API-route guards in `lib/guard.js`.
- **Auto sign-out after 30 minutes of inactivity** (protects a portal left open on a shared machine).
- **API rate limiting** (sliding window) on the video list, upload, share-creation, bulk-share, bulk share actions (resend/extend/revoke), and share playback-event endpoints; fails open so an infrastructure hiccup never blocks real users.
- Auth0 sign-ups can be disabled tenant-wide so strangers can't self-register. (Access is by email identity, so this is the primary guard against self-registering as an approved/admin address.)
- **Geo location whitelist** _(admin, Settings tab)_ — restricts access by the connecting country (from Vercel's edge geo header). Two independent whitelists, each **off by default**: a viewer whitelist (`GEO_WHITELIST` env var, gates the homepage, `/watch/[id]`, and share/bundle links) and a separate admin whitelist (`ADMIN_GEO_WHITELIST` env var, gates `/admin` and every `/api/admin/*` route). Both whitelists are env-only and shown **read-only** in the admin UI — only the enforcement on/off toggle is editable there. Keeping the admin whitelist separate means a traveling admin is never blocked by the viewer whitelist, and even if the admin whitelist itself locks an admin out, it can still be fixed directly in Vercel without `/admin` needing to be reachable. On top of that, `ADMIN_GEO_BYPASS_EMAILS` (also env-only, shown read-only) lists admin emails that always skip the admin geo check outright, regardless of country or the toggle — a standing safety net an admin arms ahead of travel, since it still needs a redeploy to take effect.

## Homepage & viewer experience
- **Modern dark design** — glassmorphism, gradient accents, Inter typography.
- **Chapters** _(admin, Videos tab)_ — timestamps viewers click to jump into a long recording. One per line,
  `24:15 Sermon`, accepting `M:SS`, `MM:SS` and `H:MM:SS`, sorted by time on save so typed order never matters. Lines that
  cannot be used are reported back with their line number and a reason rather than silently dropped. The list renders under
  the player and only becomes clickable once player.js reports ready — if it never loads, the chapters stay readable as
  plain text rather than becoming buttons that do nothing.
- **Notes** _(admin, Videos tab)_ — free text per video, shown under the player and **matched by viewer search**, so a talk
  can be found by what it covered rather than only by its title. Search is a union: Bunny still runs the title search across
  the whole library, and videos whose notes match are added by id (capped per search — **and the cap is reported**, see
  below). Every candidate goes through the same
  access pipeline, so a note match can never surface a video a viewer may not see. Rendered as plain text with line breaks
  preserved — no markup is accepted, which is why none needs sanitising.
- **My list** _(viewers)_ — save a video to come back to. A toggle beside the title on the watch page, and a "My list" row at
  the top of the library, newest saved first. Distinct from continue-watching and shown above it: this is what you **chose**,
  that is what you happened to **start**, so a saved video you never opened appears here and nowhere else. Saving is gated
  exactly like watching — you cannot save a video your groups or its publish window hide, and one that later leaves your
  access simply stops matching rather than sitting in the row unopenable. Capped at 200, refused politely at the cap rather
  than dropping the oldest silently.
- **Transcript** _(admin, Videos tab → viewers, under the player)_ — bunny.net transcribes the audio and viewers get the
  spoken text under the player, collapsed by default. Every line carries the timestamp it was said at and clicking one seeks
  there — a chapter at the resolution of a sentence. A search box inside the panel filters to matching lines, and the
  **every language bunny produced is kept**, with a picker in the panel when there is more than one — translation is billed
  per language, so ingesting only one would mean paying for tracks nobody could read, and a language the video does not have
  is reported rather than quietly answered with another. **Search reads every language too**: searching in Spanish finds the
  sermon whose Spanish translation says it. Translations are searched inside Redis, which hands back only the matching video
  ids, so a library of many-language sermons does not make every search load every translation. The
  **library search matches what was said**, joining the same union as notes above and obeying the same cap and the same
  access pipeline, so a transcript match can never surface a video a viewer may not see. **Transcribing costs money**
  (bunny bills about $0.10 per minute of video), so the price is printed on the admin control. Two clicks, not one, because
  bunny's transcription is asynchronous — but **one click, not two**: queueing records the video, and both the admin Videos tab and a **scheduled job** collect whatever bunny has finished since, so a transcript no longer waits for an admin to come back. *Fetch captions* still works for anyone who wants it now. The job is inert until `CRON_SECRET` is set (see Configuration); it runs daily, which every Vercel plan allows, and can run every 15 minutes on Pro. Before this, forgetting the second click left a video that had really been transcribed and paid for, with no transcript and nothing saying why.
  A video that was never transcribed shows no panel at all, and the public watch page never shows one — its visitors are
  signed out, and the transcript endpoint requires an approved viewer.
- **Search finds other forms of a word** _(viewer)_ — in notes, "baptism" finds "baptised", "baptized" and
  "baptizing"; "forgiving" finds "forgiveness". Every word of a multi-word search must appear somewhere in the notes, in
  any order. It only ever **adds** matches, and it is deliberately cautious: endings that are also ordinary letters
  ("-er", "-en") are left alone so "Peter" never finds "pet", and words match whole. A search that is a Bible passage is
  answered by the passage alone. Titles are searched by bunny as plain text, and transcripts stay plain text too (stemming
  tens of kilobytes per video on every search is a cost the search box cannot carry).
- **Search by passage** _(viewer)_ — searching for a Bible passage finds every video whose **title or notes** cite an
  **overlapping** passage, however it was written: "Philippians 2" finds "Phil 1:27–2:11", and "Philippians" finds
  "Php 4:13". bunny's own title search is plain text, so for a query that is a passage — and only then — every title is
  read and passage-matched here (up to 1,000 videos; past that the search says it was cut). Book names, common abbreviations, numbered books ("1 Cor", "First John", "II Tim"), cross-chapter
  ranges and verse lists are read, and it only ever **adds** matches. Under the notes on the watch page, the passages the title
  and notes cite appear as links that open the library searched for that passage. **Browse by book** on the homepage (collapsed,
  and only loaded when opened — it pages through the whole library at bunny) lists every book the viewer's titles and notes cite,
  with how many videos cite it; clicking one searches that book. Counted after the same playable, group and schedule
  filters as the list, since a count is itself information; a library past 1,000 videos says it was cut. Cautious about inventing references: a book name
  needs a chapter number and a capital letter, the chapter must exist in that book, and an abbreviation typed on its own
  ("phil") is not read as a book.
- **Link to a moment** _(viewer, watch page)_ — a *Copy link at 24:15* button under the player copies the page address with the
  current position on it, and opening a link with `?t=` starts there. An explicit timestamp **beats the saved resume
  position**: the viewer followed a link to a point, and sending them where they last stopped would quietly ignore what they
  clicked. A value that is not a timestamp is ignored rather than read as 0:00, so a mangled link leaves resume alone instead
  of dropping them at the start. Reads plain seconds, `1:30`, `1:02:03` and `1h2m3s`. Works on the share and public watch
  pages too, since the button copies whatever address the player is already on.
- **Rate a video** _(viewer, watch page)_ — 👍 or 👎 beside the title; pressing the vote you already hold clears it, which is
  the only way to take one back. **A viewer sees their own vote and nobody else's** — the totals go to staff, on the admin
  Videos tab, never to viewers. In a library watched by a few dozen people a visible "2 down" on someone's teaching is a
  social problem the product does not need, and at that size a public counter is close to attributable anyway. The vote is
  stored under the viewer's own key (`ratings:{email}`); the totals are plain integers holding no address at all, and **the
  vote and its total are written together in one Redis step**, so they cannot disagree. *Recount ratings* on the Settings
  tab rebuilds every total from the votes, for totals written before that was true. Rating obeys group scope and the publish window exactly as watching does, and
  answers 404 rather than 403, so it cannot be used to find out which guids exist.
- **Comments** _(viewer, watch page)_ — a discussion under each video. Anyone who can watch the video can read its comments
  and add one (up to 1,000 characters); a comment appears at once. **Other viewers see the author's account name, never
  their email** — the profile name, or the part of the email before the @ when the profile has none or the name is itself
  an email address. An author can delete their own comment at any time; an owner, or anyone holding **Remove any viewer's
  comment** (Roles tab — every role that could manage viewers was given it once on 2026-10-11), can remove anyone's from the same place, and that removal is in the Activity log. Staff who can
  read the viewer list also see each author's email, so an abusive comment can be traced to an account. Comments obey group
  scope and the publish window exactly as watching does, are rate limited per person (30 an hour), capped at 500 per video,
  removed with the video, and shown as plain text — nothing typed becomes markup or a link.
- **Suggested chapters** _(admin, Videos tab)_ — optionally the same transcription job asks bunny to propose chapters (a
  tick-box on the transcribe control, off by default, no extra charge). The proposal is only ever a proposal: *Suggest
  chapters* loads it **into the chapters box** to edit and save, and replacing text already there asks first. Nothing on
  the transcription path writes to the stored chapter list — the AI proposes, a person accepts, through the same save a
  hand-typed list goes through. Suggestions are held to exactly the rules a typed line is: duplicate timestamps, titles
  past the end of the video and anything over the 100-chapter limit are skipped and reported, not quietly dropped.
- **Public (unlisted) videos** _(admin, Videos tab)_ — share one talk with someone who has no account. Default deny: a video
  is public only when explicitly marked, and the store fails **closed**. Served from a separate `/watch/public/[id]` route
  rather than by relaxing the invite-only ones, so the entire anonymous surface is one file to audit. The publish window and
  the viewer geo whitelist still apply; groups do not (they narrow viewer access and a visitor is not a viewer) and there is
  no watermark (it stamps the viewer's own address, and a visitor has none). No search, no library listing, no counts, no
  progress tracking. Playback is still a signed, time-limited embed token — public means no login, not an unsigned URL.
- **Podcast feed** _(viewer, Activity page)_ — a private per-subscriber RSS feed for listening in a podcast app. **Carries
  video unless a recording has an audio file** (see *Listen only*): bunny.net Stream has no audio-only rendition, so otherwise the enclosure points at the smallest MP4 the library
  offers, and a service is still a large download. The feed URL is a bearer credential (podcast apps cannot log in), so the
  UI says to treat it like a password and "New link" revokes the old one immediately. Access is re-checked on every fetch,
  items obey groups and publish windows, and removing a viewer revokes their feed. Inert without `BUNNY_CDN_HOSTNAME`, and
  needs MP4 Fallback enabled on the Bunny library. **Each episode shows its own thumbnail** as artwork (a custom one when
  set on bunny.net), served from a stable address on this app that is re-checked like the feed on every fetch — so art
  disappears with access, and apps are not handed an expiring bunny.net link to cache. Thumbnails are 16:9 while podcast
  apps expect square art, so some apps crop them.
- **Access-request notifications** — a genuinely new request emails and pushes everyone holding `viewers.manage`, addressed
  by capability rather than a hardcoded list. A re-ask while one is pending does not re-notify, and a notification failure
  never fails the request itself.
- **Adjustable app icon** _(admin, Settings tab)_ — choose any image and it becomes the home-screen icon for new installs,
  the iOS icon and the podcast cover, with no redeploy. It is cropped to a square from the centre and resized in the
  browser; the server re-checks every size is a PNG of exactly that size before storing it — never an SVG, which could
  carry script. **Reset to default** brings the built-in icon back. Installed apps pick it up when their browser next
  re-checks the manifest. Push notifications show it too; only the notification badge (drawn by Android as a one-colour silhouette) stays built-in, and a custom icon is offered to Android as a
  plain icon rather than a "maskable" one, since an arbitrary image has no guaranteed safe zone.
- **Adjustable site name** _(admin, Settings tab)_ — the portal's display name, editable live with no redeploy.
  Applies to the header on every page, the recipient-facing share/bundle shell, the browser tab title, and the PWA
  manifest (so an installed app carries it too). Resolved **server-side** and passed through page props rather than
  fetched by the browser the way the palette is: a palette can be applied after paint because it only sets CSS
  variables, but a name is rendered text, so a client fetch would flash the default first or disagree with the
  server-rendered HTML. Blank resets to the default; an unreadable value falls back to it rather than rendering an
  empty header. Capped at 40 characters, with a home-screen short name derived at a word boundary.
  The service worker serves the manifest **network-first** (icons stay cache-first — they never change) and the
  response is marked `must-revalidate`, so neither the SW cache nor the HTTP cache pins an installed app to the
  name it had at install. When the new name actually appears on a home screen is then the OS's call: promptly on
  Chrome desktop, up to a day or so for an Android WebAPK, and not until re-adding on iOS.
- **Admin-adjustable color palette** _(admin)_ — 7 presets plus custom hex colors, applied to **all** visitors; cached client-side with a no-flash pre-paint script so returning visitors never see a color flicker.
- **Video thumbnails** — the homepage upgrades to a responsive **thumbnail grid** (16:9 cards with a play overlay) when thumbnails are configured, and falls back to a clean title list otherwise. The admin library shows thumbnails too. Thumbnail URLs are **CDN token-signed** so they work with "Block Direct URL File Access" enabled.
- **Search** — viewers can search the whole library (debounced): titles, notes and transcripts in every language, by passage and by word form (see Chapters, Notes, Transcript and the two search entries above).
- **Collections / categories** — filter the homepage by collection via chips.
- **Resume playback & Continue-watching** — videos remember where each viewer left off (via player.js); the homepage shows a Continue-watching strip with progress bars. Degrades gracefully if the player protocol is unavailable.
- **Admin-adjustable video count** _(admin)_ — hard cap enforced in code (bunny.net's API doesn't honor it as a strict limit).
- **Custom ordering** _(admin)_ — drag-to-reorder; newly uploaded videos float to the top (newest first) until placed.
- **Pagination** — 10 per page with Previous/Next.
- Autoplay disabled on all embedded players.

## Video playback & security
- Every play uses a **signed, time-limited bunny.net embed token**, generated fresh per request — never a permanent or public URL.
- Direct bunny.net CDN file URLs are never used or exposed by the app.
- Thumbnail requests carry the site's `Referer`, so hotlink protection blocks direct/off-site access while the app still works.
- **Viewer watermark** — an optional overlay of the signed-in viewer's email on the player itself, for traceability, on both `/watch/[id]` and private share links (`/s/[id]`). Layered and most-specific-wins: per-share choice (Default/Always/Never, set when creating a link) > per-video choice _(admin, Videos tab)_ > global default _(admin, Settings tab)_ — and an **exempted** viewer _(admin, Settings tab)_ never sees a watermark no matter what else is set. Honest limitation: this is deterrence and traceability, not DRM — a determined viewer can still crop it out of a screen recording.

## Video management _(admin)_
- **Upload directly from the browser to bunny.net** — TUS resumable upload with a progress bar, **drag-and-drop**, and **cancel/retry** for in-progress uploads (a cancelled upload cleans up its half-created video). The Bunny API key never reaches the client.
- **Encoding status** — per-video "Processing %" / "Failed" badges, auto-refreshing while anything is encoding.
- **Rename** videos inline.
- **Delete** videos — removes them from bunny.net and forgets everything stored about them here (order, schedule, chapters, notes, transcript, public flag, rating totals, comments, group scopes), for single and bulk delete alike (`lib/videoCleanup.js`), so a recycled guid never inherits another video's data.
- **Bulk video operations** — multi-select any number of videos and **bulk delete** or **bulk assign to a collection** in one action, mirroring the bulk-share UX: every video is processed independently, so one failure never blocks the rest, and per-video success/failure is reported. Bulk delete also prunes the saved order in one pass (capped at 50 videos per action).
- **Drag-to-reorder** the library.
- **Search/filter** the library.
- **Collections** — create/delete collections and assign each video to one.
- **Per-video watermark override** — set a video to always/never watermark regardless of the global default (see Video playback & security above); stored as portal-only metadata, never sent to bunny.net.
- **Per-video analytics** — a collapsible panel per video rolling up its existing share tracking: total shares, unique recipients, views, started, completed, completion rate, and average watched %. Reads only fields already stored by the share flow below — adds no new tracking and no new fetch (computed from the shares already loaded for the Shares tab). The same rollup is also listed, sorted by shares, in the Analytics tab's **Share performance by video**.

## Private share links (per-recipient sharing) _(admin)_
- Generate a private link for any video, addressed to one or more recipient emails in a single action — each recipient gets their own independently-revocable link. Emails are entered as removable chips/tags (type or paste, comma/space/newline-separated) rather than one at a time.
- **Forced login** — opening the link requires an Auth0 login and only plays if the logged-in email matches the one specified.
- Wrong-account attempts show a generic mismatch message — **the intended recipient's email is never revealed**.
- **Adjustable expiry** per link (default 72 hours, capped at 720 / 30 days).
- **Per-share watermark override** — Default/Always/Never selector in both the single and bulk share forms, stored only when explicitly chosen; overrides the video's and the global watermark setting for that link (see Video playback & security above).
- **Bulk share** _(admin)_ — multi-select any number of videos in the Videos tab and share all of them with several recipients in one action; every recipient × video pair gets its own independently-revocable link (capped at 50 videos, 50 recipients, 300 total links per action).
- **Share a whole collection** _(admin, Videos tab → Collections)_ — a **Share** button on each collection reuses the exact same bulk-share flow above instead of hand-picking videos: it pre-selects every video currently assigned to that collection and opens the bulk-share form. Still capped at 50 videos per action (the bulk-share limit); a collection with more videos than that shares only the first 50, with a note in the UI saying so.
- **Add recipients by viewer tag** _(admin, single share, bulk share, and Private list forms)_ — if any approved viewers carry tags (see People & oversight below), the form shows an "Add viewers by tag" picker that appends every viewer with that tag straight into the recipients field, instead of pasting emails by hand.
- **Email delivery** _(opt-in)_ — a checkbox emails the link(s) straight to each recipient via [Resend](https://resend.com), so the admin no longer has to copy-and-send by hand. Best-effort: a mail failure never blocks link creation.
- **Bundles: one place per recipient, not one email per action** — once a recipient has 2+ currently-active shares (from any single-share or bulk-share action, in any order), they automatically get one consolidated **bundle page** (`/b/[id]`) listing everything shared with them, and every later notification becomes one updated email pointing at that page instead of a new standalone email. Their first-ever share still gets a plain single-link email. Signing in once (the same Auth0 login every share already requires) unlocks the bundle page and every individual link addressed to that email — there's no separate re-verification step. The bundle page is a pure grouping list of ids; each item's title, expiry, and status is always read live from its own share record, so revoking or expiring one item is reflected instantly.
- **Private list** _(admin, Videos tab)_ — a **"Private list"** button on each video opens a persistent, editable invite for that one video, YouTube/Drive-style. Add any number of emails at once, entered as removable chips/tags just like the single share form, with the same "Add viewers by tag" picker for adding a whole tagged group in one click. Adding is idempotent per email — anyone the list already has a live invite for is left completely untouched (no duplicate share, no re-sent notification); only genuinely new emails get a fresh share created (at the maximum 720h/30-day expiry, so the invite reads as durable rather than needing a per-invite expiry decision) and, if requested, an email. Removing an email **revokes its share immediately** and re-inviting that email later creates a brand-new share, not a resurrection of the old one. A **"Notify new people by email"** checkbox, checked by default (matching Google Drive/YouTube's own share dialogs), controls only the notification: unchecked, every newly added email still gets a fully live, playable share, it just skips the send.
  - **Independently tracked, not "every active share for this video."** The list is its own feature-owned index (`lib/privateList.js`, one Redis hash per video mapping email → the shareId it created) — it is deliberately *not* a filter over every currently-active share for that video. A share for the same video and email created through the regular Share/Bulk Share button is invisible to the list and untouched by it either way: it doesn't count as "already on the list" (adding that email through the list still creates its own separate, independently-revocable share), and removing that email from the list only revokes the list's own share — the other one stays fully active. Different videos' lists are unrelated keys. A tracked entry whose share was revoked/expired/purged by some other means (e.g. directly from the Shares tab) is self-healing — the next read drops it from the view and sweeps the stale mapping, so a later re-invite is never blocked. None of this changes how bundles work: a private-list share can still be swept into a recipient's consolidated bundle exactly like any other share, and removing it from the list is reflected on the bundle page the same way any other revoke is (the bundle always re-checks each item's live status; it never shrinks its own tracked item list as a side effect).
  - **Visibly marked in the Shares tab.** A share created through a video's Private list is tagged (`viaPrivateList` on the share record) and shown there with a **"via Private list"** marker, next to the "part of a bundle" link if it has one. Without this, a share made through the regular Share button and one made through the Private list for the same video+email look identical in the Shares tab — revoking "the regular one" there is unverifiable, and revoking the wrong row silently (and correctly) makes it vanish from the Private list too, since it's the same token. The marker makes that coupling visible instead of surprising.
- **Resend** — re-deliver a link's own email to its original recipient (rate-limited, like link creation). Available singly per link or as a **bulk action** across a multi-selected set of links, with per-link success/failure reported so one bad link never blocks the rest of the batch.
- **Extend** — push a link's expiry forward from now (not from its old, possibly-already-passed expiry) without creating a new link or URL — the symmetric counterpart to revoke. Works on an already-expired-but-not-revoked link (the realistic "it lapsed, give me a few more days" case); refuses outright on a revoked link, so extend can never act as a silent un-revoke. If the link belongs to a bundle, extending it also pushes the bundle's own expiry forward so the bundle page doesn't lapse before that link does. Available singly or as a **bulk action** (one hours value applied across the selection, per-link success/failure reported).
- **Instant revocation** — kill any active link immediately, one click, or as a **bulk action** across a multi-selected set. Revoking is a soft-delete (the link is marked revoked, not deleted outright), so a revoked link stays visible with a "Revoked" status instead of silently disappearing, and can never be extended back to life.
- **Un-revoke** — undo an accidental revoke: clears the revoked mark and restores exactly the expiry the link had before it was revoked, no new link/token minted. Kept deliberately separate from both Extend and Revoke (neither can double as an un-revoke) as its own considered action. Available singly or as a **bulk action** (per-link success/failure reported; a not-actually-revoked link in the selection is reported failed, not silently skipped).
- **Permanent delete** — once a link has been revoked, it can additionally be **permanently deleted**: a real removal from Redis, gone from the admin list for good. Only ever available after a soft-revoke, so the irreversible step is always a deliberate second act on top of the reversible one, never a shortcut around it. Available singly or as a **bulk action**; the bulk form is confirmed before it runs (irreversible) and any selected link that isn't already revoked is reported failed rather than silently skipped.
- **Bulk share commands stay flat as the share count grows** — the Shares list, share-creation's own-recipient dedup check, and every bulk action above batch their Redis reads into a single `MGET` for the whole set instead of one `GET` per link; bulk delete goes further and batches its writes too (one multi-key `DEL` + one multi-member `SREM` for the whole eligible selection). At 1,000 shares, loading the Shares list costs a handful of Redis commands, not one per share.
- **Persistent bundle-link button** — any share row that belongs to a bundle shows a durable **Bundle link** button (copies `/b/[id]`) right alongside Resend/Extend/Revoke, not just a one-time link in the share-creation success toast.
- **Inert until configured** — the email checkbox and Resend button stay hidden unless `RESEND_API_KEY` is set; without it, sharing works exactly as before (copy the link manually).
- **Per-link status** — Active / Expired / Revoked, view count + last-viewed time (every visit counts, not just the first), and real playback signal reported by the player itself: play count, furthest-watched %, and a "Completed" badge — not just whether the page was opened.
- Expired/revoked links show the same clean "expired or doesn't exist" message either way, so a dead link never reveals which kind of dead it is.

## Watch history / "my activity" _(all approved viewers, plus admin lookup)_
- A nav-bar **Activity** link opens `/activity` for any signed-in approved viewer or admin (same server-side gate as the homepage).
- A viewer sees their own watch history — the same progress data already shown as "Continue watching" on the homepage, just as a full list (title, position/duration, last-watched time). No new tracking.
- **Admins additionally get a dropdown** to look up any approved viewer's watch history by email, via a new admin-only endpoint (`GET /api/admin/viewer-activity`, `requireAdmin`, restricted to emails on the approved-viewer list) that reads that viewer's own `progress:<email>` Redis hash — the same data `/api/progress` reads for the caller's own session.

## People & oversight _(admin)_
- **Approved viewer management** — add/remove emails, with **bulk add** (paste comma/space/newline-separated lists; validated + deduped).
- **Viewer last-seen** — each viewer's most recent activity time.
- **Viewer tags/groups** _(admin, Viewers tab)_ — tag any approved viewer with free-text labels (e.g. "Team A") to group them, instead of the list staying a flat set of emails. Add/remove a tag on one viewer inline (chip editor per row), or multi-select viewers and **tag/untag the selection** in one action — every email is processed independently, so one failure never blocks the rest (mirrors the bulk-share/bulk-video-ops idiom). A **filter-by-tag** dropdown narrows the list to one group. Tags are purely a grouping label — they don't themselves grant access — but they let **bulk-share and the single-share form** target a group by picking its tag instead of pasting emails one at a time (see Private share links above), and removing a viewer outright also clears their tags. Capped at 20 tags per viewer, 40 characters per tag.
- **Staff limited to certain groups** _(admin, Roles tab)_ — a person's roles can carry a **group limit** ("Limit to certain groups", needs `GROUP_CONTENT_GATING=1`). Their capabilities then reach only those groups, their members, and the videos those groups grant, and in the library they see what those groups see. They upload into their groups, delete only videos no other group can see, add new viewers straight into one of their groups (membership written before the approval, so a failure never leaves someone approved in no group), and change who is in their groups — but never create, re-scope or delete a group, move videos between collections, reorder the homepage, make a video public, or reach Settings, Roles, the activity log or broadcasts, which a limit strips. They can't take anyone out of their last group or remove someone who is also in another group; they don't see commenters' addresses. An owner can't be limited, and a limit whose groups were all deleted means no groups, never everything. The page header shows "Limited to …".
- **Groups** _(admin, Groups tab)_ — named, managed groups of viewers, distinct from the free-text tags above: a group has a member list and an optional **content scope** (collections and/or individual videos). Membership is editable from either direction (tick members on the group, or set a person's groups). Whether a scope restricts anything is a deployment decision — with `GROUP_CONTENT_GATING` unset (the default) groups are membership bookkeeping and nobody's library changes; set to `1`, a member sees exactly the union of their groups' collections and videos, enforced at all three points that have to agree (the homepage list, the collection filters, and direct `/watch/…` links). Groups **restrict, they do not grant**: a group scoped to nothing shows its members an empty library, and the tab warns before you save one. A viewer in no group is governed by a live setting (whole library by default, so enabling the flag never silently blanks anyone). Owners and role-holders always bypass gating (unless their roles are limited to certain groups — see below), share links are never gated, and removing a viewer clears their memberships. Capped at 100 groups, 20 groups per viewer. Deleting a collection removes it from every group that granted it, so a scope never names something that no longer exists. **A single upload can be granted as it is created**: the upload zone lists the groups (for someone holding `groups.manage` — uploading alone does not let you grant access), and files dropped while groups are ticked are added to their scopes. Nothing is ticked by default and there is no stored default group, deliberately. A group that no longer exists, or already holds its 500-entry maximum, is refused before the video is created; a grant that fails afterwards is named on the upload row rather than failing the upload. Deleting a video — singly, in bulk, or by cancelling its upload — now also clears it from every group that granted it. **Only approved viewers can be put in a group** — an address that is not on the viewer list is reported back, not written, the same rule tagging has always followed; an existing member whose approval lapsed is kept rather than evicted by an unrelated save, since removing somebody should be a decision, not a side effect. Membership needs `viewers.read` as well as `groups.manage` (it names people); the registry and the scopes need only `groups.manage`.
- **Activity / audit log** — the most recent admin actions (viewer add/remove, viewer tag/untag including bulk actions, share create/resend/extend/revoke/unrevoke/purge including bulk actions, private-list add/remove, video rename/delete, collection create/delete, role create/update/delete/assign, group create/update/delete/membership, settings, palette), each with actor and time. Logging is best-effort so it never breaks the underlying action.
- **Analytics dashboard** — total views, 30-day views, watch time, video count, a 30-day views bar chart, and a most-watched list (from bunny.net video stats + the statistics API), plus a **Share performance by video** list (shares, recipients, views, started, completed, completion rate, avg progress — see Video management above for the same rollup as a per-video collapsible panel).
- **Scheduled publish/expiry** _(admin, Videos tab)_ — per-video publish windows: hide a video until a date, after a
  date, or both. Enforced at both the homepage list and direct `/watch/…` URLs (filtering one without the other
  would not be a gate), with staff bypassing so they can preview what they scheduled. Stated honestly: this is a
  **publishing convenience, not an embargo** — it fails open (a video is shown if its window can't be read, rather
  than blanking the library on a Redis blip) and an unparseable date is ignored rather than burying content. For
  anything that genuinely must not be seen, don't upload it yet or scope it to a group. Dates are typed and shown in
  the admin's own time zone (before 2026-09-24 the editor sent them as typed, so the server read them in its own zone — UTC on Vercel).
- **Repeating windows** _(admin, Videos tab → Schedule → "Only at set times each week")_ — pick days and a time range
  ("Sundays 09:00–13:00", or Wednesday and Sunday evenings) and viewers see the video only inside those slots, still
  within its dates. Times are read in the time zone the rule was saved in (shown beside the times), so summer time does
  not move the slot; an end before the start runs past midnight. It applies everywhere the window does — library,
  search, the book index, watch page, transcripts, My List, ratings, the podcast feed and the public page — and the
  Schedule button shows "Weekly · on now" or "Weekly · off now". Staff still see the video at any time. It stops new
  visits; a player already open keeps going until its signed link runs out. One weekly rule per video, the same hours
  on each chosen day; no monthly or "first Sunday" rule.
- **Per-group publish windows** _(admin, Videos tab → Schedule)_ — besides the video's own window, give a group its
  **own** window: youth leaders see Sunday's talk from Wednesday, or a class keeps a video a month after it is hidden
  for everyone else. Group windows only ever **add** time — a member sees the video during their group's window OR the
  default one — so they cannot hide a video from a group (group scopes do that), and a video outside a viewer's group
  scope stays out of reach whatever the window says. The weekly repeat does not limit them, so leaders can preview
  outside service hours. Deleting a group removes its windows. The editor lists groups only for an admin with
  groups.manage; anyone else can still edit the dates, and the group windows they cannot see are kept as they were.
- **Viewer watermark settings** — global on/off default and a viewer-exemption list (see Video playback & security above).
- **Content-protection panel** — explains the tokenized-playback model and the bunny.net "Block Direct URL File Access" setting.

## Admin panel structure _(admin)_
- **Tabbed layout** — Videos, Viewers, Groups, Roles, Shares, Settings, Activity, Analytics — so admins jump straight to a section instead of one long scroll. Live count badges on Viewers/Shares.
- **Tabs follow capabilities** — a staff member sees only the tabs their capabilities reach, and the data behind a tab they can't reach is never even fetched. This is a tidier UI, not the access decision: every route re-checks server-side on each call.
- All admin API routes return `403` for callers without the route's capability rather than exposing any data.

## Installable app (PWA)
- **Installable on desktop and mobile** — Windows, Mac, Android, and iOS can install the portal as a standalone app (web manifest + app icon + service worker). No separate build or app store; it runs off the same Vercel deployment.
- **Login works unchanged** — the installed app is the same site, so Auth0 sign-in behaves exactly as in the browser.
- **Full admin in the installed app** — admin accounts see the Admin button and can manage everything from the installed (standalone) app, exactly as in a normal browser tab. (Admin access is still gated server-side, so nothing sensitive is exposed to non-admins either way.)
- Ships PNG app icons (192/512, maskable, plus a 180px Apple touch icon) so home-screen/taskbar icons render cleanly on every platform including iOS.
- The service worker caches only public static assets (app icons + manifest) — never API responses, authed pages, or video — so nothing private or stale is ever served.

## Push notifications
- **New-video announcements** — approved viewers who opt in with a **"Notify me"** button get a Web Push notification when a newly uploaded video finishes encoding. Each video is announced **exactly once** (an atomic Redis `SADD` guard), and only recently uploaded videos are announced, so enabling the feature never back-blasts the existing library.
- **Manual broadcasts** _(admin)_ — send a custom push message to everyone from the Settings tab.
- **Targeted & self-cleaning** — sends reach only **currently-approved** viewers and admins (a removed viewer stops receiving them even if their device subscription lingers); dead subscriptions (HTTP 404/410 from the push service) are pruned automatically.
- **Viewer-controlled** — the button toggles notifications on/off per device; unsubscribing is always allowed. Clicking a notification opens the relevant video.
- **Inert until configured** — the whole feature (button, broadcast form, sends) stays hidden and silent unless `NEXT_PUBLIC_VAPID_PUBLIC_KEY` + `VAPID_PRIVATE_KEY` are set, so it never breaks a deployment that doesn't use it.

## Platform, quality & observability
- Hosted on Vercel; dependencies install automatically during deploy (no local Node/npm required to ship).
- Settings, viewers, order, share records, bundles, watermark settings, watch history, push subscriptions, the theme, and the audit log are stored in Upstash Redis (via Vercel Storage), editable live from `/admin` without redeploying. All keys are namespaced with a `fable2:` prefix.
- Share expiry is a logical field (`expiresAt`), not raw Redis TTL — a link's own Redis record actually outlives its expiry by a 60-day grace window so an already-lapsed-but-not-revoked link can still be **extended**. All read paths (the share page, playback events, the bundle page) check `expiresAt`/`revokedAt` explicitly rather than relying on the record simply being gone.
- **Opt-in Sentry error monitoring** — modern instrumentation-file setup (client/server/edge); inert until `SENTRY_DSN` / `NEXT_PUBLIC_SENTRY_DSN` are set.
- **CI pipeline** — GitHub Actions runs lint + tests + build on every push/PR to `main`, catching breakage before Vercel deploys.
- **Tests** — over 900 Vitest tests: the pure rules (search, scripture,
  stems, schedules, comments, ratings, captions), every API route's gate, and
  the Lua scripts run against a **real redis-server** (CI installs one; locally
  those suites skip without it). New tests are checked by breaking the code
  they cover and confirming they fail.
- **Scheduled jobs** — a Vercel cron (`vercel.json`) runs the transcript
  collector daily; off until `CRON_SECRET` is set, and gated by that secret
  alone (see Configuration).
- **Query Monitor performance panel** — an opt-in floating widget, visible to signed-in users, showing Redis query count/time, outbound bunny.net/Resend/web-push call count/time, SSR cost, client render time, and process memory/uptime, with a per-request breakdown on click. Gated entirely behind `QUERY_MONITOR_ENABLED` (see Configuration knobs below); off by default with no instrumentation overhead.
- **Clean up stale items** _(admin, Shares tab)_ — sweeps shares whose record has aged past its grace window and bundles whose every member share has since expired or been revoked, so an emptied bundle doesn't sit around indefinitely after its last live item is gone.

## Series, notes, live events and staff tools

For viewers:

- **Search opens at the right moment** — a result found in a transcript shows the line and its time, and opens there. A phrase split across two lines is found too.
- **Series and "Up next"** — `/series` lists ordered sets of videos with each person's progress; the watch page says "Part 2 of 6" and offers the next one when a video ends. Each person sees only the videos they may watch, numbered without gaps.
- **Replies and reports on comments** — replies go one level deep. The author of a comment is told of a reply, and moderators of a report, by push notification where push is set up (no email). Anyone can report a comment; each person counts once and is not named.
- **My notes** — private notes at a moment of a video, listed at `/my-notes`. Nobody else can see them in the portal, staff included; they are in an owner's backup file.
- **Clip links** — *Share a clip* copies a link with a start and an end (`?t=730&end=870`); playback stops at the end. It gives nobody access.
- **Passages mentioned** — Bible passages *said* in a recording ("Philippians chapter two, verses five to eight") are shown under it and count in Browse by book and passage search.
- **Required viewing** — what a viewer's groups have been asked to watch, by when, and what is left, on the homepage.
- **Live events** — `/live` plays a stream from YouTube, Vimeo, Cloudflare Stream or bunny.net for the people it is for. Its address is handed out only to them, and only from 15 minutes before the start.
- **Weekly email** _(opt-in, on the activity page)_ — new videos, required viewing and unfinished videos, worked out with that person's own access. Every email has a one-click unsubscribe that needs no sign-in.

For staff, in `/admin` → **Tools**. Each section appears only for those who hold its capability:

| Section | Needs | What it does |
|---|---|---|
| Series | `videos.manage`, no group limit | Create, order and delete series |
| Required viewing | `groups.manage`, no group limit | Ask groups to watch videos by a date, and see who has finished |
| Live events | `videos.manage`, no group limit | Schedule a stream for everyone or for some groups |
| Comments | `comments.manage` | Reported comments first, then the latest on every video; keep or remove |
| Transcripts | `videos.manage` | Correct a line, or a misheard word everywhere; corrections are put back if the transcript is fetched again |
| Drop-off | `analytics.read` | How many viewers played each twentieth of a video |
| Export | the same capability as the screen (`viewers.read`, `shares.read`, `analytics.read`, `audit.read`), no group limit | CSV files of viewers, share links, watch activity and the audit log |
| Backup | owners only | Download everything the portal stores, and restore it |

Staff limited to certain groups see only those groups' videos here, and never an address they could not see elsewhere.

## Courses, groups, handouts, listening, languages and more

For viewers:

- **Speakers and topics** — `/browse` filters the library by either; each speaker has a page. Only videos the viewer may watch are counted or named.
- **Handouts** — files, links and discussion questions beside the player, for people who can watch the video. A file passes through the portal, which checks access every time; storage addresses are never given out.
- **Courses and certificates** — a series with a quiz after some of its parts, and a printable certificate for whoever watches every part and passes every quiz. Answers are marked on the server and never sent to the browser.
- **Group pages** — `/groups`: a note from the leader, what the group has been asked to watch, and a discussion only its members see. Leaders also see how each member is getting on, by name and never by address.
- **Live events** — a reminder on the day, a calendar entry, chat while it is on, and a link to the recording afterwards.
- **Ask the library** _(needs an AI key)_ — `/ask` answers from what is said in the videos that person may watch, in any language, with links to the moments it came from. It says so when it finds nothing.
- **Summaries** — a few paragraphs under the player. Staff write them, or have one drafted from the transcript and then edit and save it; a draft is never shown to viewers.
- **Listen only, and save for offline** _(off until staff turn it on)_ — plays on with the screen off; saved recordings play at `/downloads` with no connection. The podcast feed uses the audio file when there is one.
- **Big screen** — `/tv`: large cards, worked with a remote's arrows and OK.
- **Languages** — menus, buttons and the portal's emails in English, Spanish, French, Portuguese or Simplified Chinese. It follows the browser until the viewer chooses on their activity page.

More sections in `/admin` → **Tools**:

| Section | Needs | What it does |
|---|---|---|
| Speakers and topics | `videos.manage`, no group limit | Tag many videos at once, rename a tag everywhere, describe a speaker |
| Handouts | `videos.manage`; on a series, no group limit | Upload files (25 MB each), add links and questions |
| Courses | `videos.manage`, no group limit | Quizzes, the pass mark, and (with `viewers.read`) who has taken it |
| Group pages | `groups.manage` and `viewers.read`, no group limit | Open a page for a group and choose its leaders |
| Summaries | `videos.manage` | Write, or draft from the transcript |
| Listening | `videos.manage`, no group limit | Turn on listening and saving for offline; see how many videos have audio |
| Live events | as before | Now also chat, the recording, and *Tell people now* (a push notification) |
| Backup | owners only | Now also the encrypted weekly ones |

Live chat can be tidied by anyone with `comments.manage`.

## Configuration knobs (environment)
- `BUNNY_CDN_HOSTNAME` — enables thumbnails.
- `BUNNY_CDN_TOKEN_KEY` — signs thumbnail URLs when the pull-zone token key differs from the embed key.
- `SENTRY_*` — enable error monitoring and source-map upload.
- `NEXT_PUBLIC_VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` — enable push notifications (both required; generate with `npx web-push generate-vapid-keys`). `VAPID_SUBJECT` optionally overrides the contact URI.
- `CRON_SECRET` — switches on the weekly email (`/api/cron/daily`) and the scheduled transcript collector (`/api/cron/transcripts`, scheduled in `vercel.json`). At least 16 random characters; Vercel sends it to the job automatically. Unset (or shorter), the route answers 404 and collection happens only when an admin opens the Videos tab. The schedule is daily (`0 6 * * *`, UTC) because Vercel's Hobby plan refuses to deploy anything more frequent; on Pro, change it to `*/15 * * * *`.
- `BUNNY_STORAGE_ZONE`, `BUNNY_STORAGE_KEY`, `BUNNY_STORAGE_HOST` — file storage for handouts, backups and audio
- `BACKUP_KEY` — switches on the weekly encrypted backup
- `BUNNY_AUDIO_HOSTNAME`, `BUNNY_AUDIO_TOKEN_KEY` — serve the converted audio files
- `ANTHROPIC_API_KEY`, `AI_MODEL`, `AI_DAILY_LIMIT` — Ask the library and summary drafts
- `ANDROID_APP_ID`, `ANDROID_CERT_SHA256` — link a packaged Android app to this site
- `RESEND_API_KEY` — enable emailing/resending share links via Resend. `MAIL_FROM` optionally sets the from address (a Resend-verified sender; defaults to `onboarding@resend.dev`).
- `GEO_WHITELIST` / `ADMIN_GEO_WHITELIST` — comma-separated ISO country codes for the viewer / admin geo whitelists (see Authentication & access control above). Each only takes effect once its enforcement toggle is turned on in `/admin` → Settings; off and inert by default.
- `ADMIN_GEO_BYPASS_EMAILS` — comma-separated admin emails that always skip the admin geo check, regardless of country or the enforcement toggle. A standing safety net armed ahead of travel, not an in-the-moment fix — env var changes need a redeploy. Empty/unset by default.
- `REQUIRE_EMAIL_VERIFIED` — set to `1` to refuse sessions with an unverified email claim (see Authentication & access
  control above). Off by default; confirm your tenant emits the claim before enabling.
- `GROUP_CONTENT_GATING` — set to `1` to make group content scopes actually restrict what members see (see People & oversight above). Unset and inert by default: groups still work as membership bookkeeping.
- `QUERY_MONITOR_ENABLED` — enables the Query Monitor performance panel for signed-in users (see Platform, quality & observability above). Unset or off by default.

## Known gaps / not yet implemented
- **A staff group limit needs group gating** — limits can only be set while `GROUP_CONTENT_GATING=1`, because without it groups change nobody's library, so "sees what their groups see" would mean nothing. If gating is later turned off with limits stored, limited staff still manage only their groups' people and videos in `/admin`, but — like everyone — see the whole library.
- **`email_verified` enforcement is opt-in** — implemented and tested, but off unless `REQUIRE_EMAIL_VERIFIED=1`, because no code can prove a given Auth0 tenant emits the claim. Confirm on a preview, then turn it on.
- **Owner list is still env-frozen** — capability-based staff are managed live in `/admin` → Roles, but the owner set itself (`ADMIN_EMAILS`) is deliberately env-only: an admin-writable owner list is a bigger prize than an env var, and keeping it out of Redis is what makes self-lockout and privilege escalation structurally impossible rather than merely guarded against.
- **Search matches a phrase, not a translation of one** — every language bunny produced is searched, but each as written: searching "lost sheep" finds a sermon that says it in English, not one that only says "oveja perdida". Accents are part of a word ("donde" does not find "dónde"), as they already were for the default language. Translation matches share the same 25-match union cap as notes and the default transcript.
- **Automatic transcript collection is daily unless you are on Vercel Pro** — bunny has no webhook, so finished transcriptions are collected when an admin opens the Videos tab and by a scheduled job. On Hobby the job may only run once a day (Vercel's rule), so without an admin visit a transcript can take up to a day to appear; on Pro the schedule can be every 15 minutes. The job is off until `CRON_SECRET` is set. A job bunny never finishes is given up after three days (long enough for at least two scheduled attempts) and has to be fetched with the button.
- **Group membership needs both capabilities** — naming or changing who is in a group requires `viewers.read` on top of `groups.manage`, because membership is people data: the member addresses, the whole `email → [groupId]` map, and even the per-address refusal ("not an approved viewer") are the approved viewer list by another name. A groups-only manager keeps the registry, the scopes and a member **count**.
- **The library is read up to 1,000 videos** — bunny hands videos over 100 at a time, and every list that means the
  whole library (admin Videos tab, Analytics, the homepage, the podcast feed, Browse by book, a passage search) reads
  up to 10 pages. Past that, the Videos tab and Analytics say so and a search is told it was cut, rather than any of
  them presenting a partial library as the whole one. Plain title search is done by bunny across everything. Only the
  66-book Protestant canon is read for passages.
- **A cut search says so** — two caps shorten a search: 25 note/transcript matches pulled in by id, then the admin's homepage count (and a passage search that could not read every title is reported the same way). Both are now reported rather than quietly returning a shorter list, because a viewer whose sermon was match 26 otherwise saw a search that confidently did not contain it. The count is only claimed when it is **exact**: matches dropped at the union cap were never fetched, so whether they would have survived the group and schedule filters is genuinely unknown, and the notice says "and there are more" rather than inventing a number.
- **Comments cannot be edited** — delete and post again. They are not on public links or share links, whose viewers are not approved accounts.
- **Watch coverage is what the browser reports** — good enough to see who has finished, not proof against someone forging requests. A video counts as finished at 18 of its 20 parts. Drop-off counting starts with this release, so older viewing is not in the chart.
- **A live stream is only as private as its service** — the portal decides who is given the address, not who can use it afterwards. Use an unlisted stream, or one limited to the portal's address. A recording is not imported: upload it, then choose it on the event.
- **Certificates are encouragement, not proof** — what was watched is what the viewer's browser reported, and nobody sees who answered a quiz.
- **Translations were not checked by native speakers**, cover the viewer's side only (admin is in English), and show English for a moment before they apply. Dates follow the browser, and anything without a translation stays in English.
- **Saving for offline is a copy on someone's device** — it is deleted when they lose access or after 30 days offline, as far as a file on another person's device can be. The watermark is not in it. The same goes for listening: the browser gets a file address that works for four hours for whoever holds it.
- **Live chat is refreshed every few seconds**, not instantly, and each open page costs a few Redis commands each time.
- **Ask the library can be wrong** — it reads machine transcripts. It finds a video by the words said in it, so something never said in so many words may be missed.
- **There is no app in the app stores.** The portal installs from the browser; `ANDROID_APP_ID` lets a packaged Android app open it without a browser bar, but making and publishing one is done outside this repo, as is anything for iOS or a TV platform.
- **Corrected transcripts do not change the captions in the player** — those are bunny.net's own copy.
- **Spoken passages come from machine transcripts** — only when the book is named in full with a chapter or verse, and an existing library fills in 25 videos per search.
- **A backup holds personal data** — a downloaded one is not encrypted, and the weekly ones cannot be opened without `BACKUP_KEY`. Restoring one brings back people and share links removed since it was made. Transcripts, push subscriptions and podcast links are left out.
- **Data left by viewers removed before 2026-10-11** — removing a viewer now deletes their progress, saved list, votes and
  comments, but people removed before that change were removed without it, and nothing sweeps up after them. Their comments
  can be deleted by hand; their old votes are still in the totals until a *Recount ratings* (which counts only stored votes,
  so it keeps them too).
- **AI chapters are suggestions, and staying that way is the design** — bunny can generate chapters from the transcript, but nothing on that path writes to the stored list: suggestions are read back read-only (`lib/aiChapters.js`) and land in the admin's textarea, where a person accepts them. A background write would be a second writer for the same field, which is how hand-written chapters get silently replaced. **The field names bunny returns (`title`/`start`) come from its docs, not from a live job** — this has never run against a real transcription, so the reader accepts a few spellings and reports what it could not read rather than returning an empty list.

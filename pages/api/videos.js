import { withMonitorApi } from "../../lib/monitor";
import { requireViewer } from '../../lib/guard';
import { allowRequest } from '../../lib/ratelimit';
import { listVideos, getVideo, thumbnailUrl, isPlayable } from '../../lib/bunny';
import { redis, k } from '../../lib/redis';
import { applyOrder } from '../../lib/order';
import { contentScopeFor, filterVideosByScope } from '../../lib/groups';
import { filterVideosBySchedule } from '../../lib/schedule';
import { loadSchedule, viewerGroupIds } from '../../lib/scheduleStore';
import { matchingNoteGuids } from '../../lib/notes';
import { loadAllNotes } from '../../lib/notesStore';
import { matchingTranscriptGuids } from '../../lib/captions';
import { loadAllTranscriptText, matchingTranslatedGuids } from '../../lib/captionsStore';
import { bookIndex, parsePassageQuery, parseReferences, passageMatches } from '../../lib/scripture';
import { listAllVideos } from '../../lib/videoLibrary';
import { spokenRefs } from '../../lib/features/spokenStore';

const PAGE_SIZE = 10;

// Cap on how many note- or transcript-only matches are pulled in by guid on a
// single search.
// Each one is a Bunny round trip, and a search that matched a hundred notes
// would be useless to read anyway.
//
// BOTH CAPS ON THIS PATH ARE NOW REPORTED. This one drops note/transcript
// matches beyond 25, and `homeCount` drops results beyond the admin's page
// size; until this was surfaced, a search simply returned fewer videos with
// nothing to say it had stopped early, and `total` described the CAPPED list
// as though it were the whole truth. A viewer whose sermon was match 26 saw a
// search that confidently did not contain it.
const MAX_NOTE_MATCHES = 25;

// The passages a video cites, from its title AND its notes — the same reading
// the sibling repos use, so "Phil 2 — Humility" counts as Philippians.
const citedIn = (video, notes) => parseReferences(`${video?.title || ''}\n${notes || ''}`);

async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  const viewer = await requireViewer(req, res);
  if (!viewer) return;
  if (!(await allowRequest('videos', viewer.email, 60, 60))) {
    return res.status(429).json({ error: 'Too many requests' });
  }

  const search = String(req.query.q || '').slice(0, 100);
  const collection = String(req.query.collection || '').slice(0, 64);
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);

  const r = redis();
  // Group content scope. Inert (always "unrestricted") unless
  // GROUP_CONTENT_GATING=1, and always unrestricted for staff — see
  // lib/groups.js. This is one of the three enforcement points that have to
  // agree; the others are /api/collections and the /watch/[id] GSSP.
  const staff = viewer.admin || viewer.staff;
  const [countRaw, orderRaw, scope, schedule, groupIds] = await Promise.all([
    r.get(k('settings:homeCount')).catch(() => null),
    r.get(k('order')).catch(() => null),
    contentScopeFor(viewer.email, { staff }),
    // Staff see unpublished and expired videos so they can find and fix them;
    // for everyone else the window applies. Paired with the /watch/[id] check.
    staff ? Promise.resolve({}) : loadSchedule(),
    // The viewer's groups, for per-group windows (lib/schedule.js).
    staff ? Promise.resolve([]) : viewerGroupIds(viewer.email),
  ]);
  const homeCount = Math.min(Math.max(parseInt(countRaw, 10) || 48, 1), 200);
  const order = Array.isArray(orderRaw) ? orderRaw : [];

  // ?index=books — the books the viewer's library cites, for "Browse by
  // book". A MODE of this route rather than a route of its own: requireViewer
  // above, and the scope and schedule resolved above, are exactly the gate
  // and filters the answer needs, and a second route would be a second copy
  // of them to keep in step. Counted AFTER isPlayable -> scope -> schedule,
  // because a count is itself information ("Philippians (3)" says three
  // videos exist). The homepage asks only when the viewer opens the list, so
  // an ordinary page load costs nothing extra.
  if (req.query.index === 'books') {
    try {
      const { videos: all, truncated } = await listAllVideos();
      const visible = filterVideosBySchedule(
        filterVideosByScope(all.filter(isPlayable), scope),
        schedule,
        Date.now(),
        groupIds
      );
      const [notesByGuid, spoken] = await Promise.all([loadAllNotes(), spokenRefs(visible.map((v) => v.guid))]);
      // Titles AND notes: a search for a book's name now passage-matches
      // titles too (below), so a book cited only in a title is listed AND
      // found when clicked. Passages heard in a recording count as well, and
      // the same search below finds them.
      const books = bookIndex(visible, (v) => citedIn(v, notesByGuid[v.guid]).concat(spoken[v.guid] || []));
      return res.json({ books, truncated });
    } catch {
      return res.status(502).json({ error: 'Could not load the book list' });
    }
  }

  try {
    // Title search stays server-side at Bunny, which searches the WHOLE
    // library. Dropping it to filter locally would only ever see the first
    // page (<=100), silently regressing search for a large library — so notes
    // are added as a UNION instead: Bunny's title matches, plus the videos
    // whose notes match, fetched by guid.
    //
    // Access is unaffected by any of this. Every candidate, however it got
    // here, goes through exactly the same isPlayable -> group scope ->
    // publish window pipeline below, so widening the search can never widen
    // what a given viewer is allowed to see.
    //
    // WITHOUT a search the candidates are the whole library (lib/videoLibrary.js),
    // not bunny's newest page: the scope, the publish windows and the admin's
    // custom order all apply BEFORE `homeCount` cuts the list, so reading only
    // the newest 100 first meant a group granted an older collection saw
    // nothing, a video dragged to the top from further back never appeared,
    // and a homepage count above 100 could not be honoured.
    let found;
    // True when bunny's title search matched more than one page returns.
    let titleSearchCut = false;
    if (search) {
      const data = await listVideos({ page: 1, perPage: 100, search, collection });
      const items = data?.items || [];
      titleSearchCut = Number(data?.totalItems) > items.length;
      found = items.filter(isPlayable);
    } else {
      // A library past the read bound is not reported here: the homepage shows
      // at most `homeCount` (200) anyway, and the admin Videos tab says so.
      const { videos: all } = await listAllVideos();
      found = all.filter(
        (v) => isPlayable(v) && (!collection || (v.collectionId || '') === collection)
      );
    }

    let candidates = found;
    // How many note/transcript matches were found but never fetched. Nonzero
    // means the answer below is incomplete in a way only this line knows.
    let unionDropped = 0;
    // True when the title passage scan below could not read every title, so
    // the answer may be missing matches — reported like the other caps.
    let titleScanIncomplete = false;
    if (search) {
      const seen = new Set(found.map((v) => v.guid));
      // Notes AND transcripts, as one union. A transcript match is the same
      // shape of claim as a note match — "this video is about that" — so it
      // joins the same list and obeys the same cap, rather than getting its
      // own budget of Bunny round trips.
      // Translations are matched inside Redis and arrive as guids only
      // (lib/captionsStore.js), so every language is searched without
      // loading every language.
      const [notesByGuid, transcriptText, translatedGuids] = await Promise.all([
        loadAllNotes(),
        loadAllTranscriptText(),
        matchingTranslatedGuids(search),
      ]);
      const matched = new Set([
        ...matchingNoteGuids(notesByGuid, search),
        ...matchingTranscriptGuids(transcriptText, search),
        ...translatedGuids,
      ]);
      const eligible = [...matched].filter((guid) => !seen.has(guid)).sort();
      // Recorded before the slice: once they are gone there is nothing left
      // to notice they were dropped.
      unionDropped = Math.max(0, eligible.length - MAX_NOTE_MATCHES);
      const extraGuids = eligible.slice(0, MAX_NOTE_MATCHES);
      if (extraGuids.length) {
        const fetched = await Promise.all(
          // A video whose note record outlived the video itself simply drops
          // out — a stale note must not break the whole search.
          extraGuids.map((guid) => getVideo(guid).catch(() => null))
        );
        candidates = found.concat(fetched.filter((v) => v?.guid && isPlayable(v)));
      }
      // A query that IS a passage ('Philippians 2') also matches TITLES citing
      // an overlapping passage in any spelling ('Phil 1:27-2:11'). Bunny
      // searched titles as plain text above and knows nothing about
      // scripture, so for a passage — and only for one — every title is read
      // and matched here. The videos arrive whole, so this costs list pages,
      // not a round trip per match, and the union cap does not apply to it.
      // Like every other candidate they still go through isPlayable, scope
      // and the publish window below.
      const passage = parsePassageQuery(search);
      if (passage) {
        try {
          const { videos: all, truncated } = await listAllVideos();
          titleScanIncomplete = truncated;
          const have = new Set(candidates.map((v) => v.guid));
          const spoken = await spokenRefs(all.map((v) => v.guid));
          const byTitle = all.filter(
            (v) =>
              v?.guid &&
              !have.has(v.guid) &&
              isPlayable(v) &&
              passageMatches(parseReferences(v.title || '').concat(spoken[v.guid] || []), passage)
          );
          candidates = candidates.concat(byTitle);
        } catch {
          // Bunny's title matches and the note matches still answer; the
          // missing title passages are reported, not hidden.
          titleScanIncomplete = true;
        }
      }
      // A note match for a video outside the requested collection would
      // quietly widen a collection filter, so honour it here too.
      if (collection) {
        candidates = candidates.filter((v) => (v.collectionId || '') === collection);
      }
    }

    const playable = filterVideosBySchedule(
      filterVideosByScope(candidates, scope),
      schedule,
      Date.now(),
      groupIds
    );
    const ordered = applyOrder(playable, order);
    const capped = ordered.slice(0, homeCount);

    const start = (page - 1) * PAGE_SIZE;
    const videos = capped.slice(start, start + PAGE_SIZE).map((v) => ({
      guid: v.guid,
      title: v.title,
      length: v.length || 0,
      collectionId: v.collectionId || '',
      thumbnail: thumbnailUrl(v),
    }));
    res.json({
      videos,
      total: capped.length,
      page,
      pages: Math.max(1, Math.ceil(capped.length / PAGE_SIZE)),
      // Only meaningful while SEARCHING. On the unfiltered view `homeCount` is
      // the admin's display choice doing exactly what it is for, and calling
      // that "truncated" would put a warning on every ordinary page load.
      truncated:
        Boolean(search) &&
        (ordered.length > homeCount || unionDropped > 0 || titleScanIncomplete || titleSearchCut),
      // What matched, before the display cap. EXACT only when the note union
      // was not cut: the matches dropped there were never fetched, so whether
      // they would have survived the scope and schedule filters is unknown,
      // and claiming a precise total would be inventing one.
      matched: ordered.length,
      matchedExact: unionDropped === 0 && !titleScanIncomplete && !titleSearchCut,
    });
  } catch {
    res.status(502).json({ error: 'Video service unavailable' });
  }
}

export default withMonitorApi(handler);

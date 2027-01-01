import Link from 'next/link';
import AppShell from '../../components/AppShell';
import ResumablePlayer from '../../components/ResumablePlayer';
import { ChevronLeftIcon } from '../../components/icons';
import { auth0 } from '../../lib/auth0';
import { trustedEmail } from '../../lib/auth';
import { redis, k } from '../../lib/redis';
import { viewerAccessFor } from '../../lib/guard';
import { contentScopeFor, isVideoVisible } from '../../lib/groups';
import { isVideoInWindowFor } from '../../lib/scheduleStore';
import { getVideoChapters } from '../../lib/chaptersStore';
import { getVideoNotes } from '../../lib/notesStore';
import { getVideo, signedEmbedUrl } from '../../lib/bunny';
import { resolveWatermark, isExempt, getVideoMode, getGlobalDefault } from '../../lib/watermark';
import { isGeoAllowed } from '../../lib/geo';
import { withMonitorPage } from '../../lib/monitor';
import { withSiteName } from '../../lib/siteNameStore';
import SaveToListButton from '../../components/SaveToListButton';
import RatingButtons from '../../components/RatingButtons';
import Comments from '../../components/Comments';
import SpokenPassages from '../../components/features/SpokenPassages';
import WatchExtras from '../../components/features/WatchExtras';
import { spokenLabels } from '../../lib/features/spokenStore';
import { getMyList } from '../../lib/mylistStore';
import { isSaved } from '../../lib/mylist';
import { getRatings } from '../../lib/ratingsStore';
import { ratingOf } from '../../lib/ratings';
import { parseTimeParam } from '../../lib/timestampLink';
import { compareReferences, formatReference, parseReferences } from '../../lib/scripture';
import { passageSearchHref } from '../../lib/searchLink';

async function gssp({ req, res, params, query, resolvedUrl }) {
  const id = String(params.id || '');
  if (!/^[0-9a-f-]{10,64}$/i.test(id)) return { notFound: true };

  const session = await auth0.getSession(req, res);
  if (!session) {
    // The whole address, so a link to a moment or a clip survives signing in.
    const returnTo = encodeURIComponent(resolvedUrl || `/watch/${id}`);
    return {
      redirect: { destination: `/auth/login?returnTo=${returnTo}`, permanent: false },
    };
  }
  const email = trustedEmail(session.user);
  if (!email) {
    return { redirect: { destination: '/', permanent: false } };
  }
  // Same approval decision as /api/videos and the homepage, resolved in one
  // place so the three cannot drift (lib/guard.js).
  const { approved, owner, staff } = await viewerAccessFor(email);
  const admin = owner || staff;
  if (!(await isGeoAllowed(req, { admin, email }))) {
    return { redirect: { destination: '/', permanent: false } };
  }
  if (!approved) {
    return { redirect: { destination: '/', permanent: false } };
  }

  let video;
  try {
    video = await getVideo(id);
  } catch {
    return { notFound: true };
  }
  if (!video?.guid) return { notFound: true };

  // Group content gating, enforcement point 3 of 3 (with /api/videos and
  // /api/collections). Filtering the list without gating direct URLs would
  // not be a gate at all. Inert unless GROUP_CONTENT_GATING=1.
  const scope = await contentScopeFor(email, { staff: admin });
  if (!isVideoVisible(scope, video)) {
    return { redirect: { destination: '/', permanent: false } };
  }

  // Publish window, the direct-URL half of the same gate applied to the list in
  // /api/videos. Staff bypass it so they can preview what they scheduled.
  if (!admin && !(await isVideoInWindowFor(video.guid, email))) {
    return { redirect: { destination: '/', permanent: false } };
  }

  // Resume position, if any.
  let initialTime = 0;
  try {
    const entry = await redis().hget(k(`progress:${email}`), video.guid);
    const parsed = typeof entry === 'string' ? JSON.parse(entry) : entry;
    if (parsed && Number.isFinite(Number(parsed.seconds))) {
      initialTime = Number(parsed.seconds);
    }
  } catch {}

  // A ?t= in the address is an explicit request for a moment, so it beats the
  // saved resume position — the viewer followed a link to a point, and
  // sending them to where they last stopped would ignore what they clicked.
  // Null (not 0) when it cannot be read, so a mangled link leaves resume
  // alone rather than silently restarting the video.
  const requested = parseTimeParam(query?.t);
  const startExplicit = requested !== null;
  if (startExplicit) initialTime = requested;

  redis()
    .hset(k('viewer:lastseen'), { [email]: new Date().toISOString() })
    .catch(() => {});

  // Navigation sugar: a failed read degrades to no chapter list, never to a
  // broken page (lib/chaptersStore.js already swallows).
  const chapters = await getVideoChapters(video.guid);
  const notes = await getVideoNotes(video.guid);
  const spoken = (await spokenLabels([video.guid]))[video.guid] || [];
  // Read server-side so the toggle never paints 'Save' on a video already
  // saved. getMyList already swallows read failures into {}, so an unreadable
  // list starts it unsaved — which one click corrects.
  const saved = isSaved(await getMyList(email), video.guid);
  // Same posture: getRatings swallows read failures, so an unreadable rating
  // starts the buttons unpressed rather than failing a page the viewer is
  // entitled to.
  const vote = ratingOf(await getRatings(email), video.guid);

  // Best-effort — a watermark hiccup must never block playback (see
  // lib/watermark.js). No share record on a regular watch page, so only the
  // video's own setting and the global default can apply.
  let watermark = false;
  try {
    const [exempt, videoMode, globalDefault] = await Promise.all([
      isExempt(email),
      getVideoMode(video.guid),
      getGlobalDefault(),
    ]);
    watermark = resolveWatermark({ exempt, videoMode, globalDefault });
  } catch {}

  return {
    props: {
      user: { email, name: session.user.name || email },
      isAdmin: admin,
      video: { guid: video.guid, title: video.title || 'Untitled', length: video.length || 0 },
      // Signed fresh on every request — never a permanent URL.
      embedUrl: signedEmbedUrl(video.guid),
      initialTime,
      startExplicit,
      watermark,
      chapters,
      notes,
      spoken,
      saved,
      vote,
    },
  };
}

export const getServerSideProps = withMonitorPage(withSiteName(gssp));

export default function Watch({
  user,
  isAdmin: admin,
  video,
  embedUrl,
  initialTime,
  startExplicit,
  watermark,
  siteName,
  chapters,
  notes,
  spoken,
  saved,
  vote,
}) {
  // From the title AND the notes. Both are passage-matched by search now
  // (pages/api/videos.js reads every title for a passage query), so a passage
  // read from either finds this video again when clicked.
  const passages = parseReferences(`${video.title || ''}\n${notes || ''}`).sort(compareReferences);
  return (
    <AppShell siteName={siteName} user={user} isAdmin={admin} approved wide>
      <Link href="/" className="back-link">
        <ChevronLeftIcon /> Library
      </Link>
      <div className="watch-head">
        <h1 className="watch-title">{video.title}</h1>
        <SaveToListButton guid={video.guid} initialSaved={saved} />
        <RatingButtons guid={video.guid} initialVote={vote} />
      </div>
      <ResumablePlayer
        embedUrl={embedUrl}
        videoId={video.guid}
        initialTime={initialTime}
        startExplicit={startExplicit}
        title={video.title}
        watermark={watermark}
        watermarkLabel={user.email}
        chapters={chapters}
        showTranscript
      />
      <WatchExtras videoId={video.guid} />
      {/* Shown for notes OR for passages alone: a passage can come from the
          title, and a video with no notes must still get its links. */}
      {notes || passages.length ? (
        <section className="card card-pad video-notes">
          <h2 className="section-title">{notes ? 'Notes' : 'Passages'}</h2>
          {/* Plain text with line breaks preserved by CSS. React escapes text
              nodes, so there is no markup to sanitise — which is exactly why
              the field does not accept markup. */}
          {notes ? <p className="notes-body">{notes}</p> : null}
          {passages.length ? (
            <nav className="passages" aria-label="Passages this video cites">
              {/* Each opens the library searched for that passage, which
                  finds every video whose notes cite an overlapping one. The
                  search is the ordinary scoped one, so a link can never show
                  a viewer something new. */}
              <span className="passages-label">Passages</span>
              <div className="chips">
                {passages.map((ref) => {
                  const label = formatReference(ref);
                  return (
                    <Link key={label} href={passageSearchHref(label)} className="chip passage-chip">
                      {label}
                    </Link>
                  );
                })}
              </div>
            </nav>
          ) : null}
        </section>
      ) : null}
      <SpokenPassages labels={spoken} shown={passages.map(formatReference)} hrefFor={passageSearchHref} />
      <Comments guid={video.guid} />
    </AppShell>
  );
}

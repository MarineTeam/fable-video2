// The seam between this repo and lib/features/*.
//
// The feature modules (series, notes, required viewing, digest, and so on) are
// the same code in the sibling portals. Everything that differs — how a caller
// is authorized, how the library is read, how Redis, mail and push are reached
// — is behind the functions here, so a feature never reaches past this file.
//
// It adds NO access rule of its own. Each function calls the repo's existing
// guard, and the order for a viewer is the watch page's: signed in, approved,
// region, group scope, publish window (staff exempt).
import { auth0 } from './auth0';
import { normalizeEmail, trustedEmail } from './auth';
import { redis, rawRedis, k } from './redis';
import { getSessionEmail, requireActor, requireViewer, resolveActor, viewerAccessFor } from './guard';
import { CAP, hasCapability } from './capabilities';
import { emailsHoldingCapability } from './roles';
import { isGeoAllowed } from './geo';
import {
  contentScopeFor,
  filterVideosByScope,
  groupIdsForEmail,
  isVideoVisible,
  loadGroupMemberships,
  loadGroups,
  membersOfGroup,
  sortedGroups,
} from './groups';
import { isScoped, videoInScope } from './staffScopeRules';
import { filterVideosBySchedule } from './schedule';
import { isVideoInWindowFor, loadSchedule } from './scheduleStore';
import { getVideo, isPlayable, signedCdnUrl, thumbnailUrl } from './bunny';
import { lowestRenditionHeight, mp4Path } from './podcast';
import { listAllVideos } from './videoLibrary';
import { allowRequest } from './ratelimit';
import { logAction, recentActions } from './audit';
import { sendToAll } from './push';
import { mailEnabled as mailOn, sendMail as deliver } from './mail';
import { getSiteName } from './siteNameStore';
import { loadShares, shareStatus } from './share';
import { getVideoNotes } from './notesStore';
import { displayName } from './comments';
import {
  getTranscriptLanguages,
  getVideoTranscript,
  setTranscriptLanguage,
  setVideoTranscript,
} from './captionsStore';
import { normalizeSpokenText } from './captions';

export { k, normalizeEmail };
export const normalizeSpoken = normalizeSpokenText;
export const db = () => redis();
export const rawDb = () => rawRedis();
export const KEY_PREFIX = k('');
export const LOGIN_URL = '/auth/login';
export { watchHref } from './watchPath';

// The names the features use -> this repo's capabilities. No new capability
// exists for any of them: each is the one that already covers that kind of act.
const CAPS = {
  videosManage: CAP.VIDEOS_MANAGE,
  commentsManage: CAP.COMMENTS_MANAGE,
  viewersRead: CAP.VIEWERS_READ,
  sharesRead: CAP.SHARES_READ,
  analyticsRead: CAP.ANALYTICS_READ,
  auditRead: CAP.AUDIT_READ,
  groupsManage: CAP.GROUPS_MANAGE,
};

// --- Who is calling ---------------------------------------------------------

async function groupIdsOf(email) {
  try {
    return await groupIdsForEmail(email);
  } catch {
    return [];
  }
}

// A signed-in, approved viewer in an allowed region, or null after the guard
// has already answered.
export async function requireViewerCtx(req, res) {
  const viewer = await requireViewer(req, res);
  if (!viewer) return null;
  return {
    email: viewer.email,
    owner: viewer.admin,
    staff: Boolean(viewer.admin || viewer.staff),
    groupIds: await groupIdsOf(viewer.email),
  };
}

// The same access decision for an address with no session — used when something
// is about to be SENT to that person. Null when they are not approved. Region
// is not checked: there is no request to read a country from, and opening what
// was sent goes through the ordinary gate.
export async function ctxForEmail(raw) {
  const email = normalizeEmail(raw);
  if (!email) return null;
  const { approved, owner, staff } = await viewerAccessFor(email);
  if (!approved) return null;
  return { email, owner, staff: owner || staff, groupIds: await groupIdsOf(email) };
}

// For getServerSideProps. Returns { redirect } or { props } for PortalShell.
export async function pageViewer({ req, res, resolvedUrl }) {
  const session = await auth0.getSession(req, res);
  if (!session) {
    return {
      redirect: { destination: `${LOGIN_URL}?returnTo=${encodeURIComponent(resolvedUrl)}`, permanent: false },
    };
  }
  const home = { redirect: { destination: '/', permanent: false } };
  const email = trustedEmail(session.user);
  if (!email) return home;
  const { approved, owner, staff } = await viewerAccessFor(email);
  const admin = owner || staff;
  if (!approved || !(await isGeoAllowed(req, { admin, email }))) return home;
  return {
    props: {
      user: { email, name: session.user.name || email },
      isAdmin: admin,
      siteName: await siteName(),
    },
  };
}

// A staff member holding `cap` (a CAPS name, or 'owner'), or null after a 403.
// `unscoped` refuses group-scoped staff: for anything portal-wide.
// 'any' asks only that they hold something CAPS lists: for the Tools tab, whose
// sections each have their own gate.
export async function requireStaffCtx(req, res, cap, { unscoped = false } = {}) {
  const actor = await requireActor(req, res, CAPS[cap] || (await anyHeld(cap, req, res)) || CAP.ROLES_MANAGE);
  if (!actor) return null;
  const scoped = isScoped(actor);
  if ((cap === 'owner' && !actor.owner) || (unscoped && scoped)) {
    res.status(403).json({ error: 'Forbidden' });
    return null;
  }
  return staffCtx(actor);
}

async function anyHeld(cap, req, res) {
  const email = cap === 'any' ? await getSessionEmail(req, res) : '';
  if (!email) return null;
  const { capabilities } = await resolveActor(email);
  return Object.values(CAPS).find((name) => hasCapability(capabilities, name));
}

function staffCtx(actor) {
  return {
    email: actor.email,
    owner: actor.owner,
    scoped: isScoped(actor),
    can: (name) => (name === 'owner' ? actor.owner : actor.owner || hasCapability(actor.capabilities, CAPS[name])),
    videoAllowed: (video) => videoInScope(actor, video),
  };
}

// What an address may do as staff, with no session. For notifications.
export async function staffCtxForEmail(email) {
  return staffCtx(await resolveActor(normalizeEmail(email)));
}

// --- The library ------------------------------------------------------------

const shape = (video, schedule = {}) => ({
  guid: video.guid,
  title: video.title || 'Untitled',
  length: video.length || 0,
  collectionId: video.collectionId || '',
  dateUploaded: video.dateUploaded || null,
  // When it became watchable, as far as the default window says.
  publishedAt: latest(video.dateUploaded, schedule[video.guid]?.from),
  thumbnail: thumbnailUrl(video),
});

function latest(a, b) {
  const times = [a, b].map((v) => (v ? new Date(v).getTime() : NaN)).filter(Number.isFinite);
  return times.length ? new Date(Math.max(...times)).toISOString() : null;
}

// One video as this viewer may watch it, or null. Null covers missing, out of
// scope and outside the window alike, so a caller can only answer 404.
export async function visibleVideo(ctx, guid) {
  if (typeof guid !== 'string' || !/^[0-9a-f-]{10,64}$/i.test(guid)) return null;
  let video;
  try {
    video = await getVideo(guid);
  } catch {
    return null;
  }
  if (!video?.guid) return null;
  const scope = await contentScopeFor(ctx.email, { staff: ctx.staff });
  if (!isVideoVisible(scope, video)) return null;
  if (!ctx.staff && !(await isVideoInWindowFor(video.guid, ctx.email))) return null;
  return shape(video);
}

// Any video by id, with no viewer check. Staff routes only, after videoAllowed.
export async function anyVideo(guid) {
  if (typeof guid !== 'string' || !/^[0-9a-f-]{10,64}$/i.test(guid)) return null;
  try {
    const video = await getVideo(guid);
    return video?.guid ? shape(video) : null;
  } catch {
    return null;
  }
}

// A signed address of the video's smallest ordinary file, which stops working
// after ttlSeconds, or null. Listening, saving for offline and the audio job
// use it (lib/features/listening.js), each after its own check of who may.
export async function videoFileUrl(guid, ttlSeconds) {
  const video = await getVideo(guid).catch(() => null);
  return video?.guid ? signedCdnUrl(mp4Path(video.guid, lowestRenditionHeight(video)), ttlSeconds) || null : null;
}

// The whole library once, to be narrowed per person by visibleFrom(). Split so
// a job covering many people reads bunny a single time.
export async function loadLibrary() {
  const [{ videos, truncated }, schedule] = await Promise.all([listAllVideos(), loadSchedule()]);
  return { videos: videos.filter(isPlayable), truncated: Boolean(truncated), schedule };
}

export async function visibleFrom(library, ctx) {
  const scope = await contentScopeFor(ctx.email, { staff: ctx.staff });
  const inScope = filterVideosByScope(library.videos, scope);
  const live = ctx.staff ? inScope : filterVideosBySchedule(inScope, library.schedule, Date.now(), ctx.groupIds);
  return live.map((video) => shape(video, library.schedule));
}

export async function visibleVideos(ctx) {
  const library = await loadLibrary();
  return { videos: await visibleFrom(library, ctx), truncated: library.truncated };
}

// For staff pickers: everything, as the library lists it.
export async function allVideos() {
  const library = await loadLibrary();
  return library.videos.map((video) => shape(video, library.schedule));
}

export const videoNotes = (guid) => getVideoNotes(guid);

// --- People and groups ------------------------------------------------------

export async function listGroups() {
  const [groups, memberships] = await Promise.all([loadGroups(), loadGroupMemberships()]);
  return sortedGroups(groups).map((group) => ({
    id: group.id,
    name: group.name,
    members: membersOfGroup(memberships, group.id),
  }));
}

export async function listViewers() {
  const [emails, lastSeen, groups] = await Promise.all([
    redis().smembers(k('viewers')),
    redis().hgetall(k('viewer:lastseen')),
    listGroups(),
  ]);
  return (emails || [])
    .map(String)
    .sort()
    .map((email) => ({
      email,
      addedAt: null,
      lastSeen: lastSeen?.[email] || null,
      groups: groups.filter((g) => g.members.includes(email)).map((g) => g.name),
    }));
}

// Owners included.
export const moderatorEmails = () => emailsHoldingCapability(CAP.COMMENTS_MANAGE);

// --- Progress, shares, audit ------------------------------------------------

// guid -> { seconds, duration, title, updatedAt }
export async function progressOf(email) {
  const raw = (await redis().hgetall(k(`progress:${email}`))) || {};
  const out = {};
  for (const [guid, value] of Object.entries(raw)) {
    const entry = typeof value === 'string' ? safeJson(value) : value;
    if (!entry) continue;
    out[guid] = {
      seconds: Number(entry.seconds) || 0,
      duration: Number(entry.duration) || 0,
      title: entry.title || '',
      updatedAt: entry.updatedAt || null,
    };
  }
  return out;
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export async function listShares() {
  const ids = ((await redis().smembers(k('shares'))) || []).map(String);
  const shares = (await loadShares(ids)).filter(Boolean);
  return shares.map((share) => ({
    videoId: share.videoId,
    email: share.email,
    createdAt: share.createdAt || null,
    expiresAt: share.expiresAt || null,
    status: shareStatus(share),
  }));
}

export const auditEntries = () => recentActions(1000);
export const audit = (actor, action, detail) => logAction(actor, action, detail);

// --- Transcripts ------------------------------------------------------------

export const transcriptLanguages = (guid) => getTranscriptLanguages(guid);
export const transcriptCues = (guid, lang = null) => getVideoTranscript(guid, lang);

// Writes cues back to whichever track they came from. Throws when not stored.
export async function saveTranscriptCues(guid, lang, cues) {
  const { default: fallback } = await getTranscriptLanguages(guid);
  const result =
    !lang || lang === fallback
      ? await setVideoTranscript(guid, cues)
      : await setTranscriptLanguage(guid, lang, cues);
  if (!result?.ok) throw new Error(result?.error || 'Could not store the transcript');
}

// --- Limits, mail, push, naming ---------------------------------------------

// `perHour` requests an hour for one person in one bucket. Fails open.
export const allowHourly = (bucket, email, perHour) => allowRequest(bucket, email, perHour, 3600);

export const mailEnabled = () => mailOn();
// { to, subject, html, text, headers } -> true when accepted.
export const sendMail = async (message) => (await deliver(message)).ok === true;

// Best-effort; only devices that turned notifications on receive anything.
export async function sendPush(emails, { title, body, url }) {
  if (!emails.length) return;
  await sendToAll({ title, body, url }, { toEmails: emails });
}

export async function siteName() {
  return getSiteName();
}

export const appBaseUrl = () => (process.env.APP_BASE_URL || '').trim().replace(/\/+$/, '');
export const signingSecret = () => process.env.AUTH0_SECRET || '';

// The name other viewers see beside something this person wrote.
export async function sessionDisplayName(req, res, email) {
  try {
    return displayName((await auth0.getSession(req, res))?.user?.name || '', email);
  } catch {
    return displayName('', email);
  }
}

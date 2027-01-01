import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Tools from '../components/features/admin/Tools';
import AppShell from '../components/AppShell';
import EmailTagInput from '../components/EmailTagInput';
import {
  CheckIcon,
  CopyIcon,
  GripIcon,
  LinkIcon,
  MailIcon,
  PencilIcon,
  TrashIcon,
  UploadIcon,
  XIcon,
} from '../components/icons';
import { auth0 } from '../lib/auth0';
import { trustedEmail } from '../lib/auth';
import { resolveActor } from '../lib/guard';
import { grantCommentModeration } from '../lib/commentsGrant';
import { logAction } from '../lib/audit';
import { loadGroups } from '../lib/groups';
import { effectiveScopeGroups, isScoped } from '../lib/staffScopeRules';
import { CAP } from '../lib/capabilities';
import { PRESETS, COLOR_KEYS, applyTheme, validateTheme, THEME_STORAGE_KEY } from '../lib/theme';
import { rollupSharesByVideo } from '../lib/videoAnalytics';
import { windowState } from '../lib/schedule';
import { DEFAULT_SITE_NAME, MAX_SITE_NAME_LENGTH } from '../lib/siteName';
import { chaptersToText, parseChapters } from '../lib/chapters';
import { sameChapters } from '../lib/aiChapters';
import { MAX_NOTES_LENGTH } from '../lib/notes';
import { isGeoAllowed } from '../lib/geo';
import { withMonitorPage } from '../lib/monitor';
import { withSiteName } from '../lib/siteNameStore';
import { resetMonitorCalls } from '../lib/monitorClient';

// Server-side gate: non-admins are redirected before any admin UI is sent.
async function gssp({ req, res }) {
  const session = await auth0.getSession(req, res);
  if (!session) {
    return { redirect: { destination: '/auth/login?returnTo=/admin', permanent: false } };
  }
  // Unverified sessions are not signed in as far as access is concerned; '/'
  // explains why rather than looping through login.
  const email = trustedEmail(session.user);
  if (!email) {
    return { redirect: { destination: '/', permanent: false } };
  }
  // The admin area is open to owners (ADMIN_EMAILS) and to anyone holding at
  // least one capability. Which tabs they see is filtered from the same set
  // below — that filtering is a convenience, never the gate: every route
  // re-checks the capability server-side on each call.
  let actor = await resolveActor(email);
  if (!actor.staff) {
    return { redirect: { destination: '/', permanent: false } };
  }
  // The one-time comment-moderation grant (lib/commentsGrant.js) runs on the
  // first staff visit after deploy. Best-effort: the page loads regardless,
  // and a failure is retried on the next visit.
  try {
    const granted = await grantCommentModeration();
    if (granted.length) {
      await logAction('system', 'role.update', `comments.manage granted to ${granted.join(', ')} (viewer managers)`);
      actor = await resolveActor(email);
    }
  } catch (err) {
    console.error('Could not grant comment moderation:', err);
  }
  if (!(await isGeoAllowed(req, { admin: true, email }))) {
    return { redirect: { destination: '/', permanent: false } };
  }
  return {
    props: {
      user: { email, name: session.user.name || email },
      mailOn: Boolean(process.env.RESEND_API_KEY),
      pushOn: Boolean(process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY),
      owner: actor.owner,
      capabilities: actor.capabilities,
      // Group-scoped staff: the groups their roles reach, for the page's
      // pickers and the "Limited to" note. null for everyone else.
      scopeGroups: await scopeGroupsFor(actor),
    },
  };
}

// Only groups that still exist count (lib/staffScopeRules.js).
async function scopeGroupsFor(actor) {
  if (!isScoped(actor)) return null;
  const groupsById = await loadGroups().catch(() => ({}));
  return effectiveScopeGroups(actor.staffScope, groupsById).map((id) => ({ id, name: groupsById[id].name }));
}

export const getServerSideProps = withMonitorPage(withSiteName(gssp));

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function fmtDuration(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

function fmtWhen(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString();
}

const isEncodingStatus = (v) => v.status >= 0 && v.status <= 3;
const isFailedStatus = (v) => v.status === 5 || v.status === 6;

// Tab -> the capabilities that make it worth showing (any one is enough).
// Purely presentational: the server-side guard on each route is the actual
// access decision, so a hidden tab is a tidier UI, not a security boundary.
const TAB_CAPS = {
  Videos: [CAP.VIDEOS_READ, CAP.VIDEOS_MANAGE, CAP.VIDEOS_UPLOAD],
  Viewers: [CAP.VIEWERS_READ, CAP.VIEWERS_MANAGE],
  Shares: [CAP.SHARES_READ, CAP.SHARES_MANAGE],
  Groups: [CAP.GROUPS_MANAGE],
  Roles: [CAP.ROLES_MANAGE],
  Settings: [CAP.SETTINGS_MANAGE],
  Activity: [CAP.AUDIT_READ],
  Analytics: [CAP.ANALYTICS_READ],
  // Each section inside decides for itself (/api/admin/tools).
  Tools: [
    CAP.VIDEOS_MANAGE,
    CAP.GROUPS_MANAGE,
    CAP.COMMENTS_MANAGE,
    CAP.VIEWERS_READ,
    CAP.SHARES_READ,
    CAP.AUDIT_READ,
    CAP.ANALYTICS_READ,
  ],
};
const TAB_ORDER = ['Videos', 'Viewers', 'Groups', 'Roles', 'Shares', 'Settings', 'Activity', 'Analytics', 'Tools'];

export default function Admin({ user, mailOn, pushOn, owner, capabilities, siteName, scopeGroups = null }) {
  const caps = useMemo(() => new Set(capabilities || []), [capabilities]);
  const can = useCallback((cap) => owner || caps.has(cap), [owner, caps]);
  const TABS = useMemo(
    () => TAB_ORDER.filter((name) => owner || TAB_CAPS[name].some((c) => caps.has(c))),
    [owner, caps]
  );
  const [tab, setTab] = useState(TABS[0] || 'Videos');
  // The tabs below are pure React state, not routes — switching tabs fires
  // no navigation event, so the Query Monitor's per-view call log wouldn't
  // otherwise reset here. Without this, a tab that lazily fetches its own
  // data would show the previous tab's calls too, and a tab whose data
  // loaded once upfront would look frozen forever.
  useEffect(() => {
    resetMonitorCalls();
  }, [tab]);
  const [videos, setVideos] = useState([]);
  // True when the library is larger than the admin list can read in full.
  const [videosTruncated, setVideosTruncated] = useState(false);
  const [collections, setCollections] = useState([]);
  const [viewers, setViewers] = useState([]);
  const [shares, setShares] = useState([]);
  const [loadError, setLoadError] = useState('');

  // Each loader is skipped when the caller lacks the capability to read it —
  // otherwise a staff member with, say, only shares.read would greet every
  // page load with a 403 banner for data they were never meant to see.
  const loadVideos = useCallback(async () => {
    if (!can(CAP.VIDEOS_READ)) return;
    try {
      const data = await api('/api/admin/videos');
      setVideos(data.videos || []);
      setVideosTruncated(Boolean(data.truncated));
      setLoadError('');
    } catch (err) {
      setLoadError(err.message);
    }
  }, [can]);
  const loadCollections = useCallback(async () => {
    if (!can(CAP.VIDEOS_READ)) return;
    try {
      setCollections((await api('/api/admin/collections')).collections || []);
    } catch {}
  }, [can]);
  const loadViewers = useCallback(async () => {
    if (!can(CAP.VIEWERS_READ)) return;
    try {
      setViewers((await api('/api/admin/viewers')).viewers || []);
    } catch {}
  }, [can]);
  const loadShares = useCallback(async () => {
    if (!can(CAP.SHARES_READ)) return;
    try {
      setShares((await api('/api/admin/shares')).shares || []);
    } catch {}
  }, [can]);

  useEffect(() => {
    loadVideos();
    loadCollections();
    loadViewers();
    loadShares();
  }, [loadVideos, loadCollections, loadViewers, loadShares]);

  // Auto-refresh encoding badges while anything is processing.
  useEffect(() => {
    if (!videos.some(isEncodingStatus)) return;
    const t = setInterval(loadVideos, 10000);
    return () => clearInterval(t);
  }, [videos, loadVideos]);

  // Per-video analytics panel is a pure rollup of the shares already loaded
  // for the Shares tab — no extra fetch, no new tracking.
  const shareRollup = useMemo(() => rollupSharesByVideo(shares), [shares]);

  return (
    <AppShell siteName={siteName} user={user} isAdmin approved wide>
      <h1>
        Admin
        {Array.isArray(scopeGroups) ? (
          <span
            className="badge"
            style={{ marginLeft: '0.6rem' }}
            title="Your roles reach only these groups, their members, and the videos they grant"
          >
            {scopeGroups.length ? `Limited to ${scopeGroups.map((g) => g.name).join(', ')}` : 'Limited to no groups'}
          </span>
        ) : null}
      </h1>
      {loadError ? <p className="error-text">{loadError}</p> : null}
      <div className="tabs" role="tablist">
        {TABS.map((name) => (
          <button
            key={name}
            type="button"
            role="tab"
            aria-selected={tab === name}
            className={tab === name ? 'tab active' : 'tab'}
            onClick={() => setTab(name)}
          >
            {name}
            {name === 'Viewers' && viewers.length ? (
              <span className="tab-badge">{viewers.length}</span>
            ) : null}
            {name === 'Shares' && shares.length ? (
              <span className="tab-badge">{shares.length}</span>
            ) : null}
          </button>
        ))}
      </div>

      {tab === 'Videos' ? (
        <VideosTab
          videos={videos}
          truncated={videosTruncated}
          setVideos={setVideos}
          collections={collections}
          viewers={viewers}
          reloadVideos={loadVideos}
          reloadCollections={loadCollections}
          reloadShares={loadShares}
          mailOn={mailOn}
          shareRollup={shareRollup}
          scopeGroups={scopeGroups}
        />
      ) : null}
      {tab === 'Viewers' ? <ViewersTab viewers={viewers} reload={loadViewers} scopeGroups={scopeGroups} /> : null}
      {tab === 'Groups' ? (
        <GroupsTab viewers={viewers} videos={videos} collections={collections} />
      ) : null}
      {tab === 'Roles' ? <RolesTab viewers={viewers} owner={owner} /> : null}
      {tab === 'Shares' ? <SharesTab shares={shares} reload={loadShares} mailOn={mailOn} /> : null}
      {tab === 'Settings' ? <SettingsTab pushOn={pushOn} /> : null}
      {tab === 'Activity' ? <ActivityTab /> : null}
      {tab === 'Tools' ? <Tools /> : null}
      {tab === 'Analytics' ? <AnalyticsTab shareRollup={shareRollup} /> : null}
    </AppShell>
  );
}

// ---------------------------------------------------------------- Videos tab

// A collection can hold more videos than one bulk-share action accepts —
// keep this in lockstep with MAX_VIDEOS in pages/api/admin/bulk-share.js.
const BULK_SHARE_MAX_VIDEOS = 50;

function VideosTab({
  videos,
  truncated,
  setVideos,
  collections,
  viewers,
  reloadVideos,
  reloadCollections,
  reloadShares,
  mailOn,
  shareRollup,
  scopeGroups,
}) {
  // Group-scoped staff (lib/staffScopeRules.js): uploads go to their own
  // groups, and the library-wide controls — collections, the homepage order,
  // public links — are not theirs. The routes refuse all of it independently.
  const scoped = Array.isArray(scopeGroups);
  const [filter, setFilter] = useState('');
  const [uploads, setUploads] = useState([]);
  const [dragOver, setDragOver] = useState(false);
  const [dragIndex, setDragIndex] = useState(null);
  const [editing, setEditing] = useState(null); // { guid, title }
  const [shareFor, setShareFor] = useState(null); // guid
  const [privateListFor, setPrivateListFor] = useState(null); // guid
  const [scheduleFor, setScheduleFor] = useState(null); // guid
  const [notesFor, setNotesFor] = useState(null); // guid
  const [notesDraft, setNotesDraft] = useState('');
  const [notesStatus, setNotesStatus] = useState('');
  const [chaptersFor, setChaptersFor] = useState(null); // guid
  const [chaptersDraft, setChaptersDraft] = useState('');
  const [chaptersStatus, setChaptersStatus] = useState('');
  const [chaptersIgnored, setChaptersIgnored] = useState([]);
  const [transcribeStatus, setTranscribeStatus] = useState({}); // guid -> message
  // Opt-in and unticked by default: chapter suggestions ride along with the
  // same transcription job at no extra charge, but a video whose chapters are
  // already typed has no use for them. Nothing they produce is ever saved.
  const [wantChapters, setWantChapters] = useState(false);
  const [publicStatus, setPublicStatus] = useState('');
  const [copiedId, setCopiedId] = useState('');
  const [newCollection, setNewCollection] = useState('');
  const [collectionShareNotice, setCollectionShareNotice] = useState('');
  const [selected, setSelected] = useState(new Set());
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkCollection, setBulkCollection] = useState('');
  const [bulkVideoBusy, setBulkVideoBusy] = useState(false);
  const [bulkVideoResult, setBulkVideoResult] = useState(null);
  const [openAnalytics, setOpenAnalytics] = useState(new Set());
  const uploadRefs = useRef({}); // key -> { tusUpload, file, videoId }
  // The upload zone's "also visible to" groups. Applies to every file dropped
  // while ticked; starts empty on every visit, deliberately — see
  // lib/uploadGrants.js on why there is no remembered default.
  const [grantGroups, setGrantGroups] = useState(() => (scoped ? scopeGroups : []));
  // A scoped uploader's videos go to at least one of their groups; all are
  // ticked to start with, and the route refuses an empty choice.
  const [uploadGroups, setUploadGroups] = useState(() => (scoped ? scopeGroups.map((g) => g.id) : []));

  useEffect(() => {
    if (scoped) return;
    // Silently absent for someone without groups.manage, the same idiom as
    // the approval picker; the upload route refuses their groupIds anyway.
    api('/api/admin/groups')
      .then((d) => setGrantGroups(d.groups || []))
      .catch(() => {});
  }, [scoped]);
  const fileInputRef = useRef(null);

  const patchUpload = (key, patch) =>
    setUploads((list) => list.map((u) => (u.key === key ? { ...u, ...patch } : u)));

  async function startUpload(file, existingKey) {
    const key = existingKey || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const title = file.name.replace(/\.[^.]+$/, '');
    if (!existingKey) {
      setUploads((list) => [...list, { key, name: file.name, pct: 0, status: 'starting', error: '' }]);
    } else {
      patchUpload(key, { pct: 0, status: 'starting', error: '' });
    }
    try {
      const ticket = await api('/api/admin/upload', {
        method: 'POST',
        // groupIds only when something is ticked, so an ordinary upload is the
        // exact request it always was.
        body: uploadGroups.length ? { title, groupIds: uploadGroups } : { title },
      });
      const failedGroups = ticket.groups?.failed || [];
      if (failedGroups.length) {
        patchUpload(key, {
          warning: `Not added to ${failedGroups
            .map((id) => grantGroups.find((g) => g.id === id)?.name || id)
            .join(', ')} — add it on the Groups tab.`,
        });
      }
      const tus = await import('tus-js-client');
      const upload = new tus.Upload(file, {
        endpoint: ticket.endpoint,
        headers: ticket.headers,
        retryDelays: [0, 3000, 5000, 10000, 20000],
        metadata: { filetype: file.type, title },
        onError: (err) => patchUpload(key, { status: 'error', error: String(err?.message || err) }),
        onProgress: (sent, totalBytes) =>
          patchUpload(key, { status: 'uploading', pct: Math.round((sent / totalBytes) * 100) }),
        onSuccess: () => {
          patchUpload(key, { status: 'done', pct: 100 });
          setTimeout(reloadVideos, 1500);
        },
      });
      uploadRefs.current[key] = { tusUpload: upload, file, videoId: ticket.videoId };
      upload.start();
    } catch (err) {
      patchUpload(key, { status: 'error', error: err.message });
    }
    return key;
  }

  async function cancelUpload(key) {
    const ref = uploadRefs.current[key];
    try {
      ref?.tusUpload?.abort(true);
    } catch {}
    // A cancelled upload cleans up its half-created video.
    if (ref?.videoId) {
      try {
        await api(`/api/admin/videos?id=${encodeURIComponent(ref.videoId)}`, { method: 'DELETE' });
      } catch {}
    }
    patchUpload(key, { status: 'cancelled' });
    setTimeout(reloadVideos, 1000);
  }

  function retryUpload(key) {
    const ref = uploadRefs.current[key];
    if (!ref?.file) return;
    // Fresh ticket + fresh attempt (the old signature may have expired).
    startUpload(ref.file, key);
  }

  function onFiles(fileList) {
    [...fileList].forEach((file) => startUpload(file));
  }

  async function saveRename() {
    if (!editing) return;
    const { guid, title } = editing;
    setEditing(null);
    if (!title.trim()) return;
    try {
      await api('/api/admin/videos', { method: 'PUT', body: { id: guid, title: title.trim() } });
      reloadVideos();
    } catch {}
  }

  async function setCollection(guid, collectionId) {
    try {
      await api('/api/admin/videos', { method: 'PUT', body: { id: guid, collectionId } });
      reloadVideos();
    } catch {}
  }

  async function removeVideo(guid, title) {
    if (!window.confirm(`Delete "${title}"? This removes it from bunny.net permanently.`)) return;
    try {
      await api(`/api/admin/videos?id=${encodeURIComponent(guid)}`, { method: 'DELETE' });
      reloadVideos();
    } catch {}
  }

  function moveVideo(from, to) {
    if (from === to) return;
    const next = [...videos];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    setVideos(next);
    api('/api/admin/order', { method: 'POST', body: { order: next.map((v) => v.guid) } }).catch(
      () => {}
    );
  }

  function toggleSelect(guid) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(guid)) next.delete(guid);
      else next.add(guid);
      return next;
    });
  }

  function clearSelect() {
    setSelected(new Set());
    setBulkOpen(false);
    setBulkVideoResult(null);
    setCollectionShareNotice('');
  }

  function openSchedule(guid) {
    setScheduleFor(scheduleFor === guid ? null : guid);
  }

  function toggleAnalytics(guid) {
    setOpenAnalytics((prev) => {
      const next = new Set(prev);
      if (next.has(guid)) next.delete(guid);
      else next.add(guid);
      return next;
    });
  }

  function openNotes(guid, current) {
    setNotesStatus('');
    setNotesFor(notesFor === guid ? null : guid);
    setNotesDraft(current || '');
  }

  async function togglePublic(guid, next) {
    if (
      next &&
      !window.confirm(
        'Make this video watchable by anyone with the link, with no account and no sign-in?'
      )
    ) {
      return;
    }
    setPublicStatus('');
    try {
      await api('/api/admin/public-video', { method: 'POST', body: { guid, isPublic: next } });
      reloadVideos();
    } catch (err) {
      setPublicStatus(err.message);
    }
  }

  async function saveNotes(guid) {
    setNotesStatus('');
    try {
      const data = await api('/api/admin/notes', { method: 'POST', body: { guid, notes: notesDraft } });
      setNotesDraft(data.notes || '');
      setNotesStatus(data.notes ? 'Saved.' : 'Cleared.');
      reloadVideos();
    } catch (err) {
      setNotesStatus(err.message);
    }
  }

  // Transcription. TWO steps, not one, because bunny's Transcribe AI is
  // asynchronous: queueing returns immediately and the captions land minutes
  // later. Hiding that behind a poller would hide the timing and the cost
  // from the person who pressed the button.
  async function transcribe(guid, ingest) {
    setTranscribeStatus((prev) => ({ ...prev, [guid]: ingest ? 'Fetching…' : 'Queueing…' }));
    try {
      const result = await api('/api/admin/transcribe', {
        method: 'POST',
        body: { guid, ...(ingest ? { ingest: true } : { chapters: wantChapters }) },
      });
      const message = result?.queued
        ? result.chapters
          ? 'Queued with chapter suggestions — a few minutes, then Fetch captions and Suggest chapters.'
          : 'Queued — bunny takes a few minutes, then press Fetch captions.'
        : result?.ready
          ? `Fetched ${result.cues} lines (${result.language}).`
          : 'Not ready yet — give it a minute, then press Fetch captions.';
      setTranscribeStatus((prev) => ({ ...prev, [guid]: message }));
    } catch (err) {
      setTranscribeStatus((prev) => ({ ...prev, [guid]: err?.message || 'That did not work.' }));
    }
  }

  function openChapters(guid, current) {
    setChaptersStatus('');
    setChaptersIgnored([]);
    setWantChapters(false);
    setChaptersFor(chaptersFor === guid ? null : guid);
    setChaptersDraft(chaptersToText(current || []));
  }

  // Loads bunny's generated chapters INTO THE TEXTAREA. This is the accept
  // step and it is deliberately only half of one: the suggestions sit in the
  // box until the admin presses Save chapters, so what gets stored is still
  // something a person chose. Replacing text they typed asks first — the AI is
  // not allowed to overwrite someone's work on one click.
  async function suggestChapters(guid, durationSeconds) {
    setChaptersStatus('Reading…');
    setChaptersIgnored([]);
    try {
      const data = await api('/api/admin/transcribe', {
        method: 'POST',
        body: { guid, suggestions: true },
      });
      const proposed = data?.chapters || [];
      const skipped = data?.ignored || [];
      if (!proposed.length) {
        setChaptersStatus(
          skipped.length
            ? `bunny returned ${skipped.length} chapter(s) that could not be read.`
            : 'bunny has not generated chapters for this video. Transcribe again with the box ticked.'
        );
        return;
      }
      const current = parseChapters(chaptersDraft, { durationSeconds }).chapters;
      if (sameChapters(current, proposed)) {
        setChaptersStatus('The suggestions match what is already here.');
        return;
      }
      if (
        chaptersDraft.trim() &&
        !window.confirm(
          `Replace the ${current.length} chapter(s) in the box with ${proposed.length} suggested one(s)? Nothing is saved until you press Save chapters.`
        )
      ) {
        setChaptersStatus('');
        return;
      }
      setChaptersDraft(chaptersToText(proposed));
      setChaptersStatus(
        `Loaded ${proposed.length} suggestion(s)${skipped.length ? `, skipped ${skipped.length}` : ''} — edit, then press Save chapters.`
      );
    } catch (err) {
      setChaptersStatus(err?.message || 'Could not read the suggestions.');
    }
  }

  async function saveChapters(guid, durationSeconds) {
    setChaptersStatus('');
    setChaptersIgnored([]);
    try {
      const data = await api('/api/admin/chapters', {
        method: 'POST',
        body: { guid, text: chaptersDraft, durationSeconds },
      });
      // Never swallow the skipped lines — an admin who sees "Saved" while a
      // typo'd line vanished will conclude the feature is broken.
      setChaptersIgnored(data.ignored || []);
      setChaptersStatus(
        data.ignored?.length
          ? `Saved ${data.chapters.length} — ${data.ignored.length} line(s) skipped.`
          : `Saved ${data.chapters.length} chapter(s).`
      );
      setChaptersDraft(chaptersToText(data.chapters));
      reloadVideos();
    } catch (err) {
      setChaptersStatus(err.message);
    }
  }

  async function setVideoWatermark(guid, watermarkMode) {
    try {
      await api('/api/admin/videos', { method: 'PUT', body: { id: guid, watermarkMode } });
      reloadVideos();
    } catch {}
  }

  // Every id is processed independently server-side, same as bulk-share.
  async function bulkDeleteVideos() {
    if (
      !window.confirm(
        `Delete ${selected.size} video(s)? This removes them from bunny.net permanently.`
      )
    )
      return;
    setBulkVideoBusy(true);
    setBulkVideoResult(null);
    try {
      const data = await api('/api/admin/videos-bulk', {
        method: 'POST',
        body: { action: 'delete', ids: [...selected] },
      });
      setBulkVideoResult(data.results);
      reloadVideos();
      setSelected(new Set());
      setBulkOpen(false);
    } catch {
    } finally {
      setBulkVideoBusy(false);
    }
  }

  async function bulkAssignCollection() {
    setBulkVideoBusy(true);
    setBulkVideoResult(null);
    try {
      const data = await api('/api/admin/videos-bulk', {
        method: 'POST',
        body: { action: 'assign-collection', ids: [...selected], collectionId: bulkCollection },
      });
      setBulkVideoResult(data.results);
      reloadVideos();
    } catch {
    } finally {
      setBulkVideoBusy(false);
    }
  }

  async function copyText(text, id) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(''), 1500);
    } catch {}
  }

  async function addCollection(e) {
    e.preventDefault();
    const name = newCollection.trim();
    if (!name) return;
    setNewCollection('');
    try {
      await api('/api/admin/collections', { method: 'POST', body: { name } });
      reloadCollections();
    } catch {}
  }

  async function removeCollection(guid, name) {
    if (!window.confirm(`Delete collection "${name}"? Videos in it are kept.`)) return;
    try {
      await api(`/api/admin/collections?id=${encodeURIComponent(guid)}`, { method: 'DELETE' });
      reloadCollections();
      reloadVideos();
    } catch {}
  }

  // Reuses the exact same bulk-share machinery as selecting videos by hand:
  // populate the multi-select with every video in the collection and open
  // the same BulkShareForm used by the toolbar above.
  function shareCollection(guid) {
    const ids = videos.filter((v) => v.collectionId === guid).map((v) => v.guid);
    if (!ids.length) return;
    setCollectionShareNotice(
      ids.length > BULK_SHARE_MAX_VIDEOS
        ? `Collection has ${ids.length} videos — only the first ${BULK_SHARE_MAX_VIDEOS} were selected.`
        : ''
    );
    setSelected(new Set(ids.slice(0, BULK_SHARE_MAX_VIDEOS)));
    setBulkOpen(true);
    setBulkVideoResult(null);
  }

  const shown = filter
    ? videos.filter((v) => (v.title || '').toLowerCase().includes(filter.toLowerCase()))
    : videos;
  const dragEnabled = !filter && !scoped;

  return (
    <div className="tab-body">
      <div
        className={dragOver ? 'upload-zone drag card' : 'upload-zone card'}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          if (e.dataTransfer?.files?.length) onFiles(e.dataTransfer.files);
        }}
      >
        <UploadIcon width={22} height={22} />
        <p>
          Drag &amp; drop video files here, or{' '}
          <button type="button" className="linklike" onClick={() => fileInputRef.current?.click()}>
            browse
          </button>
          . Files stream from your browser straight to bunny.net.
        </p>
        {grantGroups.length > 0 ? (
          <fieldset className="upload-groups">
            <legend className="muted">
              {scoped
                ? 'Visible to your groups (at least one — applies to files dropped while ticked)'
                : 'Also visible to groups (optional — applies to files dropped while ticked)'}
            </legend>
            {grantGroups.map((g) => (
              <label key={g.id} className="upload-group">
                <input
                  type="checkbox"
                  checked={uploadGroups.includes(g.id)}
                  onChange={(e) =>
                    setUploadGroups((prev) =>
                      e.target.checked ? [...prev, g.id] : prev.filter((id) => id !== g.id)
                    )
                  }
                />
                {g.name}
              </label>
            ))}
          </fieldset>
        ) : null}
        <input
          ref={fileInputRef}
          type="file"
          accept="video/*"
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files?.length) onFiles(e.target.files);
            e.target.value = '';
          }}
        />
      </div>

      {uploads.length > 0 ? (
        <div className="upload-list">
          {uploads.map((u) => (
            <div key={u.key} className="upload-item card">
              <span className="upload-name">
                {u.name}
                {u.warning ? <span className="upload-warning"> {u.warning}</span> : null}
              </span>
              {u.status === 'uploading' || u.status === 'starting' ? (
                <>
                  <span className="progress-line">
                    <span style={{ width: `${u.pct}%` }} />
                  </span>
                  <span className="muted">{u.pct}%</span>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => cancelUpload(u.key)}>
                    <XIcon /> Cancel
                  </button>
                </>
              ) : null}
              {u.status === 'done' ? (
                <span className="badge badge-ok">
                  <CheckIcon /> Uploaded
                </span>
              ) : null}
              {u.status === 'cancelled' ? <span className="badge">Cancelled</span> : null}
              {u.status === 'error' ? (
                <>
                  <span className="badge badge-err" title={u.error}>
                    Failed
                  </span>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => retryUpload(u.key)}>
                    Retry
                  </button>
                </>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}

      <div className="library-head">
        <h2 className="section-title">Library ({videos.length})</h2>
        <input
          className="input"
          type="search"
          placeholder="Filter…"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          aria-label="Filter videos"
        />
      </div>
      {truncated ? (
        <div className="notice">
          The library has more videos than this list can show — these are the newest{' '}
          {videos.length}. Older ones still play and can be found by search.
        </div>
      ) : null}
      {!dragEnabled && videos.length > 1 ? (
        <p className="muted">Clear the filter to drag-reorder.</p>
      ) : null}

      {selected.size > 0 ? (
        <div className="bulk-toolbar card card-pad">
          <span>{selected.size} selected</span>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => setBulkOpen((v) => !v)}>
            <LinkIcon /> Bulk share
          </button>
          {scoped ? null : (
          <>
          <select
            className="select"
            value={bulkCollection}
            onChange={(e) => setBulkCollection(e.target.value)}
            aria-label="Bulk assign collection"
          >
            <option value="">No collection</option>
            {collections.map((c) => (
              <option key={c.guid} value={c.guid}>
                {c.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={bulkVideoBusy}
            onClick={bulkAssignCollection}
          >
            Assign collection
          </button>
          </>
          )}
          <button
            type="button"
            className="btn btn-ghost btn-sm danger"
            disabled={bulkVideoBusy}
            onClick={bulkDeleteVideos}
          >
            <TrashIcon /> Delete {selected.size}
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={clearSelect}>
            Clear
          </button>
        </div>
      ) : null}
      {bulkVideoResult ? (
        <ul className="bulk-share-result">
          {bulkVideoResult.map((r) => (
            <li key={r.id}>
              {r.id}: {r.ok ? 'done' : r.error || 'failed'}
            </li>
          ))}
        </ul>
      ) : null}
      {bulkOpen && selected.size > 0 ? (
        <BulkShareForm
          videoIds={[...selected]}
          mailOn={mailOn}
          viewers={viewers}
          onCreated={() => {
            reloadShares();
            clearSelect();
          }}
        />
      ) : null}

      {publicStatus ? <p className="error-text">{publicStatus}</p> : null}
      <div className="admin-rows">
        {shown.map((v, i) => (
          <div
            key={v.guid}
            className="admin-row card"
            draggable={dragEnabled}
            onDragStart={() => setDragIndex(i)}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              if (dragEnabled && dragIndex !== null) moveVideo(dragIndex, i);
              setDragIndex(null);
            }}
          >
            {dragEnabled ? (
              <span className="grip" title="Drag to reorder">
                <GripIcon />
              </span>
            ) : null}
            <input
              type="checkbox"
              checked={selected.has(v.guid)}
              onChange={() => toggleSelect(v.guid)}
              aria-label={`Select ${v.title}`}
            />
            {v.thumbnail ? (
              <img className="row-thumb" src={v.thumbnail} alt="" loading="lazy" />
            ) : (
              <span className="row-thumb row-thumb-empty" />
            )}
            <div className="row-main">
              {editing?.guid === v.guid ? (
                <form
                  className="inline-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    saveRename();
                  }}
                >
                  <input
                    className="input"
                    value={editing.title}
                    autoFocus
                    onChange={(e) => setEditing({ guid: v.guid, title: e.target.value })}
                    onBlur={saveRename}
                  />
                </form>
              ) : (
                <span className="row-title">
                  {v.title}
                  <button
                    type="button"
                    className="btn-icon"
                    title="Rename"
                    onClick={() => setEditing({ guid: v.guid, title: v.title })}
                  >
                    <PencilIcon />
                  </button>
                </span>
              )}
              <span className="row-meta muted">
                {v.length ? `${fmtDuration(v.length)} · ` : ''}
                {v.views || 0} views
                {isEncodingStatus(v) ? (
                  <span className="badge badge-warn">Processing {v.encodeProgress || 0}%</span>
                ) : null}
                {isFailedStatus(v) ? <span className="badge badge-err">Failed</span> : null}
              </span>
            </div>
            <select
              className="select"
              value={v.collectionId || ''}
              onChange={(e) => setCollection(v.guid, e.target.value)}
              aria-label="Collection"
              disabled={scoped}
              title={scoped ? 'Collections are shared across groups, so only unlimited staff can move videos between them' : undefined}
            >
              <option value="">No collection</option>
              {collections.map((c) => (
                <option key={c.guid} value={c.guid}>
                  {c.name}
                </option>
              ))}
            </select>
            <select
              className="select"
              value={v.watermarkMode || 'default'}
              onChange={(e) => setVideoWatermark(v.guid, e.target.value)}
              aria-label="Watermark"
              title="Overrides the global watermark default for this video (a per-share choice overrides this in turn)"
            >
              <option value="default">Watermark: default</option>
              <option value="always">Watermark: always</option>
              <option value="never">Watermark: never</option>
            </select>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setShareFor(shareFor === v.guid ? null : v.guid)}
            >
              <LinkIcon /> Share
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setPrivateListFor(privateListFor === v.guid ? null : v.guid)}
            >
              Private list
            </button>
            <button
              type="button"
              className={v.isPublic ? 'btn btn-sm btn-primary' : 'btn btn-ghost btn-sm'}
              disabled={scoped}
              onClick={() => togglePublic(v.guid, !v.isPublic)}
              title={
                v.isPublic
                  ? 'Anyone with the link can watch this without signing in. Click to make it private again.'
                  : 'Private. Click to let anyone with the link watch it without an account.'
              }
            >
              {v.isPublic ? 'Public' : 'Private'}
            </button>
            {v.isPublic ? (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => copyText(`${window.location.origin}/watch/public/${v.guid}`, v.guid)}
              >
                {copiedId === v.guid ? <CheckIcon /> : <CopyIcon />} Public link
              </button>
            ) : null}
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => openNotes(v.guid, v.notes)}
              title="Notes and passages for this talk — searchable by viewers"
            >
              Notes
              {v.notes ? <span className="tab-badge">•</span> : null}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => openChapters(v.guid, v.chapters)}
              title="Timestamps viewers can click to jump into a long recording"
            >
              Chapters
              {v.chapters?.length ? <span className="tab-badge">{v.chapters.length}</span> : null}
            </button>
            {/* Totals only, and staff-only. The counters hold no identities,
                so this cannot say who rated what — see lib/ratings.js. */}
            {v.rating ? (
              <span
                className="muted"
                title={`${v.rating.up} up, ${v.rating.down} down, from ${v.rating.total} viewer(s)`}
              >
                👍 {v.rating.up} · 👎 {v.rating.down}
              </span>
            ) : null}
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => openSchedule(v.guid)}
              title="Hide this video until a date, after a date, or both — or show it only at set times each week"
            >
              Schedule
              {windowState(v.schedule) === 'scheduled' ? (
                <span className="badge badge-warn">Scheduled</span>
              ) : null}
              {windowState(v.schedule) === 'expired' ? (
                <span className="badge badge-err">Expired</span>
              ) : null}
              {windowState(v.schedule) === 'live' ? (
                <span className="badge badge-ok" title={repeatSummary(v.schedule?.repeat)}>
                  {v.schedule?.repeat ? 'Weekly · on now' : 'Windowed'}
                </span>
              ) : null}
              {windowState(v.schedule) === 'off-slot' ? (
                <span className="badge badge-warn" title={repeatSummary(v.schedule?.repeat)}>
                  Weekly · off now
                </span>
              ) : null}
              {v.schedule?.groups ? (
                <span className="badge" title="Some groups have their own window">
                  +{Object.keys(v.schedule.groups).length} group
                  {Object.keys(v.schedule.groups).length === 1 ? '' : 's'}
                </span>
              ) : null}
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => toggleAnalytics(v.guid)}>
              Analytics
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm danger"
              onClick={() => removeVideo(v.guid, v.title)}
            >
              <TrashIcon />
            </button>
            {shareFor === v.guid ? (
              <ShareForm
                videoId={v.guid}
                mailOn={mailOn}
                viewers={viewers}
                onCreated={() => reloadShares()}
                copyText={copyText}
                copiedId={copiedId}
              />
            ) : null}
            {privateListFor === v.guid ? (
              <PrivateListPanel
                videoId={v.guid}
                mailOn={mailOn}
                viewers={viewers}
                onChanged={() => reloadShares()}
              />
            ) : null}
            {notesFor === v.guid ? (
              <div className="card card-pad">
                <h3 className="section-title">Notes</h3>
                <p className="muted">
                  Shown under the player and matched by viewer search, so a talk can be found by
                  what it covered rather than only by its title. Plain text — line breaks are kept,
                  formatting marks are not. Clear the box to remove them.
                </p>
                <textarea
                  className="textarea"
                  rows={8}
                  maxLength={MAX_NOTES_LENGTH}
                  value={notesDraft}
                  onChange={(e) => setNotesDraft(e.target.value)}
                  placeholder={'Philippians 4:4-9 — contentment and the peace of God.'}
                  aria-label="Notes"
                />
                <div className="field-row">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => saveNotes(v.guid)}
                  >
                    Save notes
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setNotesFor(null)}>
                    Cancel
                  </button>
                  <span className="muted">
                    {notesDraft.length}/{MAX_NOTES_LENGTH}
                  </span>
                  {notesStatus ? <span className="muted">{notesStatus}</span> : null}
                </div>
              </div>
            ) : null}
            {chaptersFor === v.guid ? (
              <div className="card card-pad">
                <h3 className="section-title">Chapters</h3>
                <p className="muted">
                  One per line, timestamp first: <code>24:15 Sermon</code>. Accepts
                  <code> M:SS</code>, <code>MM:SS</code> and <code>H:MM:SS</code>. They are sorted by
                  time on save, so the order you type them in doesn&apos;t matter. Clear the box to
                  remove them.
                </p>
                <textarea
                  className="textarea"
                  rows={6}
                  value={chaptersDraft}
                  onChange={(e) => setChaptersDraft(e.target.value)}
                  placeholder={'0:00 Worship\n18:30 Announcements\n24:15 Sermon'}
                  aria-label="Chapters"
                />
                {chaptersIgnored.length > 0 ? (
                  <ul className="bulk-share-result">
                    {chaptersIgnored.map((row) => (
                      <li key={row.line}>
                        Line {row.line} skipped — {row.reason}: <code>{row.text}</code>
                      </li>
                    ))}
                  </ul>
                ) : null}
                <div className="field-row">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => saveChapters(v.guid, v.length || 0)}
                  >
                    Save chapters
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => suggestChapters(v.guid, v.length || 0)}
                    title="Load bunny's suggested chapters into the box above — nothing is saved for you"
                  >
                    Suggest chapters
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setChaptersFor(null)}
                  >
                    Cancel
                  </button>
                  {chaptersStatus ? <span className="muted">{chaptersStatus}</span> : null}
                </div>
                <h3 className="section-title">Transcript</h3>
                <p className="muted">
                  bunny.net transcribes the audio, then viewers get a searchable transcript
                  under the player and the library can be searched by what was said. Costs
                  about <strong>$0.10 per minute</strong> of video, charged by bunny — so
                  the price is here rather than on an invoice later.
                </p>
                <div className="field-row">
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => transcribe(v.guid, false)}
                  >
                    Transcribe
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => transcribe(v.guid, true)}
                  >
                    Fetch captions
                  </button>
                  {transcribeStatus[v.guid] ? (
                    <span className="muted">{transcribeStatus[v.guid]}</span>
                  ) : null}
                </div>
                <label className="field-row">
                  <input
                    type="checkbox"
                    checked={wantChapters}
                    onChange={(e) => setWantChapters(e.target.checked)}
                  />
                  <span className="muted">
                    Also suggest chapters from the transcript. Suggestions are never saved
                    for you — press <strong>Suggest chapters</strong> above to load them
                    into the box, then save.
                  </span>
                </label>
              </div>
            ) : null}
            {scheduleFor === v.guid ? (
              <SchedulePanel
                video={v}
                groups={grantGroups}
                onClose={() => setScheduleFor(null)}
                onSaved={() => {
                  setScheduleFor(null);
                  reloadVideos();
                }}
              />
            ) : null}
            {openAnalytics.has(v.guid) ? (
              <VideoAnalyticsPanel stats={shareRollup[v.guid]} />
            ) : null}
          </div>
        ))}
        {shown.length === 0 ? <p className="empty">No videos.</p> : null}
      </div>

      {scoped ? null : (
      <div className="card card-pad collections-box">
        <h2 className="section-title">Collections</h2>
        <form className="inline-form" onSubmit={addCollection}>
          <input
            className="input"
            placeholder="New collection name"
            value={newCollection}
            onChange={(e) => setNewCollection(e.target.value)}
          />
          <button type="submit" className="btn btn-primary btn-sm">
            Create
          </button>
        </form>
        <div className="chips">
          {collections.map((c) => (
            <span key={c.guid} className="chip">
              {c.name} ({c.videoCount})
              <button
                type="button"
                className="btn-icon"
                title="Share this whole collection"
                disabled={c.videoCount === 0}
                onClick={() => shareCollection(c.guid)}
              >
                <LinkIcon width={12} height={12} />
              </button>
              <button
                type="button"
                className="btn-icon"
                title="Delete collection"
                onClick={() => removeCollection(c.guid, c.name)}
              >
                <XIcon width={12} height={12} />
              </button>
            </span>
          ))}
          {collections.length === 0 ? <span className="muted">None yet.</span> : null}
        </div>
        {collectionShareNotice ? <p className="muted">{collectionShareNotice}</p> : null}
      </div>
      )}
    </div>
  );
}

// Collapsible rollup of existing per-share tracking for one video — reads
// only fields already stored (see lib/videoAnalytics.js), tracks nothing new.
const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function repeatSummary(repeat) {
  if (!repeat) return undefined;
  return `${repeat.days.map((d) => WEEKDAY_NAMES[d]).join(', ')} ${repeat.start}–${repeat.end} (${repeat.timeZone})`;
}

function browserTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

// datetime-local wants 'YYYY-MM-DDTHH:mm' in the admin's LOCAL time; the API
// stores UTC ISO strings. Converting here, in the browser, is what makes a
// typed 09:00 mean 09:00 where the admin is — the server has no idea.
function toLocalInput(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`;
}

function fromLocalInput(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

// One video's publish window: the default dates, an optional weekly repeat,
// and optional per-group windows (lib/schedule.js). The whole entry is sent
// on every save.
//
// `groups` is empty for an admin without groups.manage. Their existing group
// windows are still sent back unchanged, so saving the dates never drops a
// window they cannot see to edit.
function SchedulePanel({ video, groups, onClose, onSaved }) {
  const schedule = video.schedule || null;
  const [from, setFrom] = useState(toLocalInput(schedule?.from));
  const [until, setUntil] = useState(toLocalInput(schedule?.until));
  const existingRepeat = schedule?.repeat || null;
  const [repeatOn, setRepeatOn] = useState(Boolean(existingRepeat));
  const [repeatDays, setRepeatDays] = useState(existingRepeat?.days || [0]);
  const [repeatStart, setRepeatStart] = useState(existingRepeat?.start || '09:00');
  const [repeatEnd, setRepeatEnd] = useState(existingRepeat?.end || '13:00');
  const [repeatZone] = useState(existingRepeat?.timeZone || browserTimeZone());
  const [groupRows, setGroupRows] = useState(() =>
    Object.entries(schedule?.groups || {}).map(([groupId, w]) => ({
      groupId,
      from: toLocalInput(w?.from),
      until: toLocalInput(w?.until),
    }))
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const groupName = (id) => groups.find((g) => g.id === id)?.name || id;
  const toggleDay = (d) =>
    setRepeatDays((days) => (days.includes(d) ? days.filter((x) => x !== d) : [...days, d].sort()));
  const patchRow = (index, patch) =>
    setGroupRows((rows) => rows.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  const unusedGroups = groups.filter((g) => !groupRows.some((r) => r.groupId === g.id));

  async function save(clear) {
    setBusy(true);
    setError('');
    const groupWindows = {};
    for (const row of groupRows) {
      if (!row.groupId || (!row.from && !row.until)) continue;
      groupWindows[row.groupId] = { from: fromLocalInput(row.from), until: fromLocalInput(row.until) };
    }
    try {
      await api('/api/admin/schedule', {
        method: 'POST',
        body: {
          guid: video.guid,
          from: clear ? '' : fromLocalInput(from) || '',
          until: clear ? '' : fromLocalInput(until) || '',
          repeat:
            clear || !repeatOn
              ? null
              : { days: repeatDays, start: repeatStart, end: repeatEnd, timeZone: repeatZone },
          groups: clear ? null : groupWindows,
        },
      });
      onSaved();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <div className="card card-pad schedule-panel">
      <h3 className="section-title">Publish window</h3>
      <p className="muted">
        Leave both blank for always visible. Staff always see the video regardless, so you can
        preview what you scheduled. This hides a video from viewers — it is a publishing
        convenience, not an embargo.
      </p>
      <div className="field-row">
        <label className="field-block">
          Visible from
          <input
            type="datetime-local"
            className="input"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
        </label>
        <label className="field-block">
          Hidden again from
          <input
            type="datetime-local"
            className="input"
            value={until}
            onChange={(e) => setUntil(e.target.value)}
          />
        </label>
      </div>

      <div className="schedule-repeat">
        <label className="upload-group">
          <input type="checkbox" checked={repeatOn} onChange={(e) => setRepeatOn(e.target.checked)} />
          Only at set times each week
        </label>
        {repeatOn ? (
          <>
            <div className="schedule-days" role="group" aria-label="Days">
              {WEEKDAY_NAMES.map((name, d) => (
                <label key={name} className="upload-group">
                  <input type="checkbox" checked={repeatDays.includes(d)} onChange={() => toggleDay(d)} />
                  {name}
                </label>
              ))}
            </div>
            <div className="field-row schedule-times">
              <input
                type="time"
                className="input"
                value={repeatStart}
                onChange={(e) => setRepeatStart(e.target.value)}
                aria-label="From"
              />
              <span className="muted">to</span>
              <input
                type="time"
                className="input"
                value={repeatEnd}
                onChange={(e) => setRepeatEnd(e.target.value)}
                aria-label="Until"
              />
              <span className="muted">{repeatZone}</span>
            </div>
            <p className="muted schedule-note">
              Visible to viewers only during these hours, within the dates above. An end time
              before the start runs past midnight. Group windows below are not limited by this.
            </p>
          </>
        ) : null}
      </div>

      {groups.length > 0 || groupRows.length > 0 ? (
        <div className="schedule-groups">
          <p className="muted schedule-note">
            Earlier or longer for a group — members of these groups can also watch during their own
            window. This only ever adds time; it never hides the video from a group (group scopes do
            that).
          </p>
          {groupRows.map((row, index) => (
            <div key={row.groupId || `new-${index}`} className="schedule-group-row">
              <select
                className="input"
                value={row.groupId}
                onChange={(e) => patchRow(index, { groupId: e.target.value })}
                aria-label="Group"
                disabled={groups.length === 0}
              >
                <option value="">Choose a group…</option>
                {row.groupId && !groups.some((g) => g.id === row.groupId) ? (
                  <option value={row.groupId}>{groupName(row.groupId)}</option>
                ) : null}
                {groups
                  .filter((g) => g.id === row.groupId || !groupRows.some((r) => r.groupId === g.id))
                  .map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
              </select>
              <input
                type="datetime-local"
                className="input"
                value={row.from}
                onChange={(e) => patchRow(index, { from: e.target.value })}
                aria-label="Group visible from"
                title="Visible to this group from"
              />
              <input
                type="datetime-local"
                className="input"
                value={row.until}
                onChange={(e) => patchRow(index, { until: e.target.value })}
                aria-label="Group hidden again from"
                title="Hidden again from (for this group)"
              />
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                aria-label="Remove group window"
                onClick={() => setGroupRows((rows) => rows.filter((_, i) => i !== index))}
              >
                ✕
              </button>
            </div>
          ))}
          {unusedGroups.length > 0 ? (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setGroupRows((rows) => [...rows, { groupId: '', from: '', until: '' }])}
            >
              Add a group window
            </button>
          ) : null}
        </div>
      ) : null}

      {error ? <p className="error-text">{error}</p> : null}
      <div className="field-row">
        <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => save(false)}>
          Save window
        </button>
        <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => save(true)}>
          Clear
        </button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function VideoAnalyticsPanel({ stats }) {
  if (!stats) {
    return (
      <div className="analytics-panel">
        <p className="muted">No shares yet for this video.</p>
      </div>
    );
  }
  return (
    <div className="analytics-panel">
      <div className="stat-cards mini">
        <div className="stat card card-pad">
          <span className="stat-num">{stats.shares}</span>
          <span className="stat-label">Shares</span>
        </div>
        <div className="stat card card-pad">
          <span className="stat-num">{stats.uniqueRecipients}</span>
          <span className="stat-label">Recipients</span>
        </div>
        <div className="stat card card-pad">
          <span className="stat-num">{stats.views}</span>
          <span className="stat-label">Views</span>
        </div>
        <div className="stat card card-pad">
          <span className="stat-num">{stats.started}</span>
          <span className="stat-label">Started</span>
        </div>
        <div className="stat card card-pad">
          <span className="stat-num">{stats.completed}</span>
          <span className="stat-label">Completed</span>
        </div>
        <div className="stat card card-pad">
          <span className="stat-num">{Math.round(stats.completionRate * 100)}%</span>
          <span className="stat-label">Completion rate</span>
        </div>
        <div className="stat card card-pad">
          <span className="stat-num">{stats.avgProgress}%</span>
          <span className="stat-label">Avg progress</span>
        </div>
      </div>
    </div>
  );
}

// A tag is a label an admin can attach to approved viewers (Viewers tab).
// This lets any multi-email recipient form add every viewer with a given
// tag in one click, instead of typing each email by hand. Shared by
// ShareForm and PrivateListPanel; BulkShareForm keeps its own longer-lived
// inline version since it drives a raw textarea, not an array.
function AddViewersByTag({ viewers, onAdd }) {
  const [tagPick, setTagPick] = useState('');

  const availableTags = useMemo(
    () => [...new Set((viewers || []).flatMap((v) => v.tags || []))].sort(),
    [viewers]
  );
  if (availableTags.length === 0) return null;

  function add() {
    if (!tagPick) return;
    const tagged = (viewers || []).filter((v) => (v.tags || []).includes(tagPick)).map((v) => v.email);
    if (tagged.length > 0) onAdd(tagged);
  }

  return (
    <div className="field-row">
      <label className="field-inline">
        Add viewers by tag
        <select className="select" value={tagPick} onChange={(e) => setTagPick(e.target.value)}>
          <option value="">Pick a tag…</option>
          {availableTags.map((tag) => (
            <option key={tag} value={tag}>
              {tag}
            </option>
          ))}
        </select>
      </label>
      <button type="button" className="btn btn-ghost btn-sm" disabled={!tagPick} onClick={add}>
        Add
      </button>
    </div>
  );
}

function ShareForm({ videoId, mailOn, viewers, onCreated, copyText, copiedId }) {
  const [emails, setEmails] = useState([]);
  const [hours, setHours] = useState(72);
  const [sendEmail, setSendEmail] = useState(false);
  const [watermark, setWatermark] = useState('default');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');

  async function submit(e) {
    e.preventDefault();
    if (emails.length === 0) return;
    setBusy(true);
    setError('');
    setResult(null);
    try {
      const data = await api('/api/admin/share', {
        method: 'POST',
        body: { videoId, emails, hours: Number(hours), sendEmail, watermark },
      });
      setResult(data);
      setEmails([]);
      onCreated();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="share-form" onSubmit={submit}>
      <AddViewersByTag
        viewers={viewers}
        onAdd={(tagged) => setEmails((prev) => [...new Set([...prev, ...tagged])])}
      />
      <EmailTagInput
        value={emails}
        onChange={setEmails}
        placeholder="Recipient email(s)"
        ariaLabel="Recipient email(s)"
      />
      <label className="field-inline">
        Expires in
        <input
          className="input input-narrow"
          type="number"
          min={1}
          max={720}
          value={hours}
          onChange={(e) => setHours(e.target.value)}
        />
        hours
      </label>
      <label className="field-inline">
        Watermark
        <select className="select" value={watermark} onChange={(e) => setWatermark(e.target.value)}>
          <option value="default">Default</option>
          <option value="always">Always</option>
          <option value="never">Never</option>
        </select>
      </label>
      {mailOn ? (
        <label className="field-inline">
          <input
            type="checkbox"
            checked={sendEmail}
            onChange={(e) => setSendEmail(e.target.checked)}
          />
          Email the link to each recipient
        </label>
      ) : null}
      <button type="submit" className="btn btn-primary btn-sm" disabled={busy || emails.length === 0}>
        {busy ? 'Creating…' : `Create ${emails.length || ''} link${emails.length === 1 ? '' : 's'}`}
      </button>
      {error ? <span className="error-text">{error}</span> : null}
      {result ? (
        <ul className="share-result-list">
          {result.created.map((r) => (
            <li key={r.id}>
              <span className="muted">{r.email}</span>
              <code>{r.url}</code>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => copyText(r.url, r.id)}>
                {copiedId === r.id ? <CheckIcon /> : <CopyIcon />}
                {copiedId === r.id ? 'Copied' : 'Copy'}
              </button>
              {r.emailed ? (
                <span className="badge badge-ok">
                  <MailIcon /> Emailed
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </form>
  );
}

// A persistent, editable invite for one video, layered on top of the same
// share primitive Share/Bulk Share use but tracked as its own list (see
// lib/privateList.js) — a share for the same video+email created through the
// regular Share/Bulk Share button is invisible to this list and untouched by
// it. Adding emails skips anyone the list already has a live invite for (no
// duplicate share, no re-sent email); removing revokes exactly the share the
// list itself created for that recipient, and inviting them again later is
// a fresh share.
function PrivateListPanel({ videoId, mailOn, viewers, onChanged }) {
  const [entries, setEntries] = useState([]);
  const [emails, setEmails] = useState([]);
  const [notify, setNotify] = useState(true);
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState('');
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');

  const loadEntries = useCallback(async () => {
    try {
      const data = await api(`/api/admin/private-list?videoId=${encodeURIComponent(videoId)}`);
      setEntries(data.entries || []);
    } catch {}
  }, [videoId]);

  useEffect(() => {
    loadEntries();
  }, [loadEntries]);

  async function submit(e) {
    e.preventDefault();
    if (emails.length === 0) return;
    setBusy(true);
    setError('');
    setResult(null);
    try {
      const data = await api('/api/admin/private-list', {
        method: 'POST',
        body: { videoId, emails, sendEmail: notify },
      });
      setResult(data);
      setEmails([]);
      await loadEntries();
      onChanged();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function remove(email) {
    setRemoving(email);
    try {
      await api(
        `/api/admin/private-list?videoId=${encodeURIComponent(videoId)}&email=${encodeURIComponent(email)}`,
        { method: 'DELETE' }
      );
      await loadEntries();
      onChanged();
    } catch {
    } finally {
      setRemoving('');
    }
  }

  return (
    <div className="private-list-panel">
      <div className="private-list-rows">
        {entries.map((s) => (
          <span key={s.id} className="chip">
            {s.email}
            <button
              type="button"
              className="btn-icon"
              title="Revoke access"
              disabled={removing === s.email}
              onClick={() => remove(s.email)}
            >
              <XIcon width={12} height={12} />
            </button>
          </span>
        ))}
        {entries.length === 0 ? <p className="muted">No one has private access yet.</p> : null}
      </div>
      <form className="private-list-form" onSubmit={submit}>
        <AddViewersByTag
          viewers={viewers}
          onAdd={(tagged) => setEmails((prev) => [...new Set([...prev, ...tagged])])}
        />
        <EmailTagInput
          value={emails}
          onChange={setEmails}
          placeholder="alice@example.com, bob@example.com"
          ariaLabel="Emails to add to the private list"
        />
        {mailOn ? (
          <label className="field-inline">
            <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} />
            Notify new people by email
          </label>
        ) : null}
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
          {busy ? 'Adding…' : 'Add to list'}
        </button>
        {error ? <span className="error-text">{error}</span> : null}
      </form>
      {result ? (
        <p className="muted">
          {result.added.length > 0
            ? `Added ${result.added.length}${
                mailOn && notify ? ` (${result.added.filter((a) => a.emailed).length} emailed)` : ''
              }`
            : ''}
          {result.skipped.length > 0
            ? `${result.added.length > 0 ? ' · ' : ''}Already on the list: ${result.skipped.join(', ')}`
            : ''}
        </p>
      ) : null}
    </div>
  );
}

function BulkShareForm({ videoIds, mailOn, viewers, onCreated }) {
  const [emailsText, setEmailsText] = useState('');
  const [hours, setHours] = useState(72);
  const [sendEmail, setSendEmail] = useState(false);
  const [watermark, setWatermark] = useState('default');
  const [tagPick, setTagPick] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');

  const availableTags = useMemo(
    () => [...new Set((viewers || []).flatMap((v) => v.tags || []))].sort(),
    [viewers]
  );

  const emails = [...new Set(
    emailsText
      .split(/[\s,;]+/)
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean)
  )];
  const totalLinks = videoIds.length * emails.length;

  function addByTag() {
    if (!tagPick) return;
    const tagged = (viewers || [])
      .filter((v) => (v.tags || []).includes(tagPick))
      .map((v) => v.email);
    if (!tagged.length) return;
    setEmailsText((prev) => {
      const existing = new Set(
        prev.split(/[\s,;]+/).map((e) => e.trim().toLowerCase()).filter(Boolean)
      );
      const merged = [...existing, ...tagged];
      return merged.join('\n');
    });
  }

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    setResult(null);
    try {
      const data = await api('/api/admin/bulk-share', {
        method: 'POST',
        body: { videoIds, emails, hours: Number(hours), sendEmail, watermark },
      });
      setResult(data);
      onCreated();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card card-pad bulk-share-form" onSubmit={submit}>
      {availableTags.length > 0 ? (
        <div className="field-row">
          <label className="field-inline">
            Add viewers by tag
            <select
              className="select"
              value={tagPick}
              onChange={(e) => setTagPick(e.target.value)}
            >
              <option value="">Pick a tag…</option>
              {availableTags.map((tag) => (
                <option key={tag} value={tag}>
                  {tag}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="btn btn-ghost btn-sm" disabled={!tagPick} onClick={addByTag}>
            Add
          </button>
        </div>
      ) : null}
      <label className="field-block">
        Recipients (one per line, or comma-separated)
        <textarea
          className="input"
          rows={3}
          required
          placeholder={'alice@example.com\nbob@example.com'}
          value={emailsText}
          onChange={(e) => setEmailsText(e.target.value)}
        />
      </label>
      <div className="field-row">
        <label className="field-inline">
          Expires in
          <input
            className="input input-narrow"
            type="number"
            min={1}
            max={720}
            value={hours}
            onChange={(e) => setHours(e.target.value)}
          />
          hours
        </label>
        <label className="field-inline">
          Watermark
          <select className="select" value={watermark} onChange={(e) => setWatermark(e.target.value)}>
            <option value="default">Default</option>
            <option value="always">Always</option>
            <option value="never">Never</option>
          </select>
        </label>
        {mailOn ? (
          <label className="field-inline">
            <input
              type="checkbox"
              checked={sendEmail}
              onChange={(e) => setSendEmail(e.target.checked)}
            />
            Email each recipient their links
          </label>
        ) : null}
      </div>
      <p className="muted">
        {videoIds.length} video{videoIds.length === 1 ? '' : 's'} × {emails.length} recipient
        {emails.length === 1 ? '' : 's'} = {totalLinks} link{totalLinks === 1 ? '' : 's'}
      </p>
      <button type="submit" className="btn btn-primary btn-sm" disabled={busy || totalLinks === 0}>
        {busy ? 'Creating…' : `Create ${totalLinks || ''} link${totalLinks === 1 ? '' : 's'}`}
      </button>
      {error ? <span className="error-text">{error}</span> : null}
      {result ? (
        <ul className="bulk-share-result">
          {result.recipients.map((r) => (
            <li key={r.email}>
              {r.email}: {r.links} link{r.links === 1 ? '' : 's'}
              {mailOn && sendEmail ? (r.emailed ? ' · emailed' : ' · email failed') : ''}
            </li>
          ))}
        </ul>
      ) : null}
    </form>
  );
}

// --------------------------------------------------------------- Viewers tab

function ViewersTab({ viewers, reload, scopeGroups }) {
  // Group-scoped staff (lib/staffScopeRules.js) add people into one of their
  // own groups, and approve requests into them.
  const scoped = Array.isArray(scopeGroups);
  const [placeIn, setPlaceIn] = useState(() => scopeGroups?.[0]?.id || '');
  const [requests, setRequests] = useState([]);
  const [groups, setGroups] = useState(() => (scoped ? scopeGroups : []));
  const [approveGroups, setApproveGroups] = useState({}); // email -> Set(groupId)
  const [email, setEmail] = useState('');
  const [bulk, setBulk] = useState('');
  const [showBulk, setShowBulk] = useState(false);
  const [status, setStatus] = useState('');
  const [tagFilter, setTagFilter] = useState('');
  const [selected, setSelected] = useState(new Set());
  const [bulkTag, setBulkTag] = useState('');
  const [bulkTagBusy, setBulkTagBusy] = useState(false);
  const [rowTagInputs, setRowTagInputs] = useState({}); // email -> draft tag text

  // The access-request queue. This block lived inside AddViewersByTag from
  // 2026-08-31 until 2026-09-24 — a different component, where setRequests,
  // setGroups and setStatus do not exist — so the queue never loaded (the
  // ReferenceErrors were swallowed by the catches) and Approve / Dismiss
  // could not be reached. It belongs here, next to the state it sets.
  const loadRequests = useCallback(async () => {
    try {
      setRequests((await api('/api/admin/access-requests')).requests || []);
    } catch {
      // A staff member without viewers.read simply has no queue to show.
    }
  }, []);

  useEffect(() => {
    loadRequests();
    if (scoped) return;
    // The group picker is a convenience on approval; silently absent for
    // someone without groups.manage, same idiom as the tab loaders above.
    api('/api/admin/groups')
      .then((d) => setGroups(d.groups || []))
      .catch(() => {});
  }, [loadRequests, scoped]);

  async function approveRequest(target) {
    const picked = [...(approveGroups[target] || [])];
    try {
      await api('/api/admin/access-requests', {
        method: 'POST',
        body: { email: target, groupIds: picked },
      });
      setStatus(`Approved ${target}.`);
      loadRequests();
      reload();
    } catch (err) {
      setStatus(err.message);
    }
  }

  async function dismissRequest(target) {
    if (!window.confirm(`Dismiss the access request from ${target}? They can ask again later.`)) {
      return;
    }
    try {
      await api('/api/admin/access-requests', { method: 'DELETE', body: { email: target } });
      loadRequests();
    } catch (err) {
      setStatus(err.message);
    }
  }

  function toggleApproveGroup(target, groupId) {
    setApproveGroups((prev) => {
      const next = new Set(prev[target] || []);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return { ...prev, [target]: next };
    });
  }

  const availableTags = useMemo(
    () => [...new Set(viewers.flatMap((v) => v.tags || []))].sort(),
    [viewers]
  );
  const shown = tagFilter ? viewers.filter((v) => (v.tags || []).includes(tagFilter)) : viewers;

  async function add(e) {
    e.preventDefault();
    const input = showBulk ? bulk : email;
    if (!input.trim()) return;
    setStatus('');
    try {
      const data = await api('/api/admin/viewers', {
        method: 'POST',
        body: scoped ? { emails: input, groupIds: [placeIn] } : { emails: input },
      });
      setStatus(
        `Added ${data.added} of ${data.submitted}${
          data.invalid?.length ? ` — invalid: ${data.invalid.join(', ')}` : ''
        }`
      );
      setEmail('');
      setBulk('');
      reload();
    } catch (err) {
      setStatus(err.message);
    }
  }

  async function remove(target) {
    if (
      !window.confirm(
        `Remove ${target} from approved viewers? Their watch history, saved list, votes and comments are deleted too, and can't be brought back.`
      )
    )
      return;
    try {
      await api('/api/admin/viewers', { method: 'DELETE', body: { email: target } });
      reload();
    } catch {}
  }

  function toggleSelect(target) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(target)) next.delete(target);
      else next.add(target);
      return next;
    });
  }

  async function tagOne(target, tag) {
    const clean = tag.trim();
    if (!clean) return;
    try {
      await api('/api/admin/viewers-bulk', {
        method: 'POST',
        body: { action: 'add-tag', emails: [target], tag: clean },
      });
      setRowTagInputs((prev) => ({ ...prev, [target]: '' }));
      reload();
    } catch (err) {
      setStatus(err.message);
    }
  }

  async function untagOne(target, tag) {
    try {
      await api('/api/admin/viewers-bulk', {
        method: 'POST',
        body: { action: 'remove-tag', emails: [target], tag },
      });
      reload();
    } catch (err) {
      setStatus(err.message);
    }
  }

  async function runBulkTag(action) {
    const clean = bulkTag.trim();
    if (!clean || selected.size === 0) return;
    setBulkTagBusy(true);
    setStatus('');
    try {
      const data = await api('/api/admin/viewers-bulk', {
        method: 'POST',
        body: { action, emails: [...selected], tag: clean },
      });
      const okCount = data.results.filter((r) => r.ok).length;
      setStatus(`${action === 'add-tag' ? 'Tagged' : 'Untagged'} ${okCount}/${selected.size}.`);
      reload();
    } catch (err) {
      setStatus(err.message);
    } finally {
      setBulkTagBusy(false);
    }
  }

  return (
    <div className="tab-body">
      {requests.length > 0 ? (
        <div className="card card-pad">
          <h2 className="section-title">
            Pending access requests <span className="tab-badge">{requests.length}</span>
          </h2>
          <div className="admin-rows">
            {requests.map((r) => (
              <div key={r.email} className="admin-row">
                <div className="row-main">
                  <span className="row-title">{r.email}</span>
                  <span className="row-meta muted">
                    Asked {fmtWhen(r.at)}
                    {r.note ? ` · “${r.note}”` : ''}
                  </span>
                  {groups.length > 0 ? (
                    <div className="chips">
                      {groups.map((g) => (
                        <label key={g.id} className="field-row">
                          <input
                            type="checkbox"
                            checked={(approveGroups[r.email] || new Set()).has(g.id)}
                            onChange={() => toggleApproveGroup(r.email, g.id)}
                          />
                          <span>{g.name}</span>
                        </label>
                      ))}
                    </div>
                  ) : null}
                </div>
                <div className="row-meta">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => approveRequest(r.email)}
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => dismissRequest(r.email)}
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      <div className="card card-pad">
        <h2 className="section-title">Approved viewers</h2>
        {scoped && scopeGroups.length > 1 ? (
          <label className="muted">
            Add to{' '}
            <select className="select" value={placeIn} onChange={(e) => setPlaceIn(e.target.value)}>
              {scopeGroups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <form className="inline-form" onSubmit={add}>
          {showBulk ? (
            <textarea
              className="textarea"
              rows={4}
              placeholder="Paste emails separated by commas, spaces, or new lines"
              value={bulk}
              onChange={(e) => setBulk(e.target.value)}
            />
          ) : (
            <input
              className="input"
              type="email"
              placeholder="viewer@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          )}
          <button type="submit" className="btn btn-primary btn-sm">
            Add
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => setShowBulk((b) => !b)}
          >
            {showBulk ? 'Single' : 'Bulk add'}
          </button>
        </form>
        {status ? <p className="muted">{status}</p> : null}
      </div>

      {availableTags.length > 0 ? (
        <div className="field-row">
          <label className="field-inline">
            Filter by tag
            <select className="select" value={tagFilter} onChange={(e) => setTagFilter(e.target.value)}>
              <option value="">All viewers</option>
              {availableTags.map((tag) => (
                <option key={tag} value={tag}>
                  {tag}
                </option>
              ))}
            </select>
          </label>
        </div>
      ) : null}

      {selected.size > 0 ? (
        <div className="bulk-toolbar card card-pad">
          <span>{selected.size} selected</span>
          <input
            className="input input-narrow"
            placeholder="Tag name, e.g. Team A"
            value={bulkTag}
            onChange={(e) => setBulkTag(e.target.value)}
          />
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={bulkTagBusy || !bulkTag.trim()}
            onClick={() => runBulkTag('add-tag')}
          >
            Tag selected
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={bulkTagBusy || !bulkTag.trim()}
            onClick={() => runBulkTag('remove-tag')}
          >
            Untag selected
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSelected(new Set())}>
            Clear
          </button>
        </div>
      ) : null}

      <div className="admin-rows">
        {shown.map((v) => (
          <div key={v.email} className="admin-row card">
            <input
              type="checkbox"
              checked={selected.has(v.email)}
              onChange={() => toggleSelect(v.email)}
              aria-label={`Select ${v.email}`}
            />
            <div className="row-main">
              <span className="row-title">{v.email}</span>
              <span className="row-meta muted">Last seen: {fmtWhen(v.lastSeen)}</span>
              <div className="chips">
                {(v.tags || []).map((tag) => (
                  <span key={tag} className="chip">
                    {tag}
                    <button
                      type="button"
                      className="btn-icon"
                      title={`Remove tag "${tag}"`}
                      onClick={() => untagOne(v.email, tag)}
                    >
                      <XIcon width={12} height={12} />
                    </button>
                  </span>
                ))}
                <form
                  className="inline-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    tagOne(v.email, rowTagInputs[v.email] || '');
                  }}
                >
                  <input
                    className="input input-narrow"
                    placeholder="+ tag"
                    value={rowTagInputs[v.email] || ''}
                    onChange={(e) =>
                      setRowTagInputs((prev) => ({ ...prev, [v.email]: e.target.value }))
                    }
                    aria-label={`Add tag to ${v.email}`}
                  />
                </form>
              </div>
            </div>
            <button
              type="button"
              className="btn btn-ghost btn-sm danger"
              onClick={() => remove(v.email)}
            >
              <TrashIcon /> Remove
            </button>
          </div>
        ))}
        {shown.length === 0 ? <p className="empty">No approved viewers{tagFilter ? ` tagged "${tagFilter}"` : ' yet'}.</p> : null}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Shares tab

function SharesTab({ shares, reload, mailOn }) {
  const [copiedId, setCopiedId] = useState('');
  const [copiedBundleId, setCopiedBundleId] = useState('');
  const [status, setStatus] = useState('');
  const [selected, setSelected] = useState(new Set());
  const [bulkHours, setBulkHours] = useState(72);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkResult, setBulkResult] = useState(null);
  const [cleanupBusy, setCleanupBusy] = useState(false);

  async function cleanup() {
    setCleanupBusy(true);
    setStatus('');
    try {
      const data = await api('/api/admin/cleanup', { method: 'POST' });
      setStatus(
        `Cleaned up: ${data.goneShares} expired share reference${data.goneShares === 1 ? '' : 's'}, ` +
          `${data.staleBundles} empty bundle${data.staleBundles === 1 ? '' : 's'}, ` +
          `${data.goneBundles} gone bundle reference${data.goneBundles === 1 ? '' : 's'}.`
      );
      reload();
    } catch (err) {
      setStatus(err.message);
    } finally {
      setCleanupBusy(false);
    }
  }

  function toggleSelect(id) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function clearSelect() {
    setSelected(new Set());
    setBulkResult(null);
  }

  async function copy(id) {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/s/${id}`);
      setCopiedId(id);
      setTimeout(() => setCopiedId(''), 1500);
    } catch {}
  }

  async function copyBundle(bundleId) {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/b/${bundleId}`);
      setCopiedBundleId(bundleId);
      setTimeout(() => setCopiedBundleId(''), 1500);
    } catch {}
  }

  async function resend(id) {
    setStatus('');
    try {
      const data = await api('/api/admin/share', { method: 'POST', body: { resend: id } });
      setStatus(data.emailed ? 'Email re-sent.' : 'Email could not be sent.');
    } catch (err) {
      setStatus(err.message);
    }
  }

  async function revoke(id) {
    if (!window.confirm('Revoke this link immediately?')) return;
    try {
      await api(`/api/admin/shares?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
      reload();
    } catch {}
  }

  async function unrevoke(id) {
    setStatus('');
    try {
      await api('/api/admin/shares', { method: 'PUT', body: { id } });
      setStatus('Link un-revoked.');
      reload();
    } catch (err) {
      setStatus(err.message);
    }
  }

  async function purge(id) {
    if (
      !window.confirm(
        'Permanently delete this revoked link? This cannot be undone — the link will no longer appear anywhere, even here.'
      )
    )
      return;
    try {
      await api(`/api/admin/shares?id=${encodeURIComponent(id)}&permanent=1`, { method: 'DELETE' });
      reload();
    } catch (err) {
      setStatus(err.message);
    }
  }

  async function extend(id) {
    const input = window.prompt('Extend expiry by how many hours (from now)?', '72');
    if (input === null) return;
    const hours = Number(input);
    if (!Number.isFinite(hours) || hours <= 0) return;
    setStatus('');
    try {
      const data = await api('/api/admin/share', { method: 'POST', body: { extend: id, hours } });
      setStatus(`Extended to ${fmtWhen(data.expiresAt)}.`);
      reload();
    } catch (err) {
      setStatus(err.message);
    }
  }

  // Every id is processed independently server-side — one bad/revoked item
  // never aborts the rest of the batch, and the per-id outcome is reported.
  async function runBulk(action) {
    if (action === 'delete') {
      const count = selected.size;
      if (
        !window.confirm(
          `Permanently delete ${count} revoked link${count === 1 ? '' : 's'}? This cannot be undone — non-revoked links in the selection are skipped and reported as failed.`
        )
      )
        return;
    }
    setBulkBusy(true);
    setBulkResult(null);
    try {
      const data = await api('/api/admin/shares-bulk', {
        method: 'POST',
        body: {
          action,
          ids: [...selected],
          hours: action === 'extend' ? Number(bulkHours) : undefined,
        },
      });
      setBulkResult(data.results);
      reload();
    } catch (err) {
      setStatus(err.message);
    } finally {
      setBulkBusy(false);
    }
  }

  return (
    <div className="tab-body">
      {status ? <p className="muted">{status}</p> : null}

      <p className="row-meta muted">
        <button type="button" className="linklike" disabled={cleanupBusy} onClick={cleanup}>
          {cleanupBusy ? 'Cleaning up…' : 'Clean up stale items'}
        </button>
      </p>

      {shares.length > 0 ? (
        <p className="row-meta muted">
          <button
            type="button"
            className="linklike"
            onClick={() => setSelected(new Set(shares.map((s) => s.id)))}
          >
            Select all
          </button>
          {selected.size > 0 ? (
            <>
              {' · '}
              <button type="button" className="linklike" onClick={clearSelect}>
                Clear
              </button>
            </>
          ) : null}
        </p>
      ) : null}

      {selected.size > 0 ? (
        <div className="bulk-toolbar card card-pad">
          <span>{selected.size} selected</span>
          {mailOn ? (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={bulkBusy}
              onClick={() => runBulk('resend')}
            >
              <MailIcon /> Resend {selected.size}
            </button>
          ) : null}
          <label className="field-inline">
            <input
              className="input input-narrow"
              type="number"
              min={1}
              max={720}
              value={bulkHours}
              onChange={(e) => setBulkHours(e.target.value)}
            />
            hours
          </label>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={bulkBusy}
            onClick={() => runBulk('extend')}
          >
            Extend {selected.size}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm danger"
            disabled={bulkBusy}
            onClick={() => runBulk('revoke')}
          >
            <XIcon /> Revoke {selected.size}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={bulkBusy}
            onClick={() => runBulk('unrevoke')}
          >
            Un-revoke {selected.size}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm danger"
            disabled={bulkBusy}
            onClick={() => runBulk('delete')}
          >
            <TrashIcon /> Delete {selected.size}
          </button>
        </div>
      ) : null}
      {bulkResult ? (
        <ul className="bulk-share-result">
          {bulkResult.map((r) => (
            <li key={r.id}>
              {r.id.slice(0, 8)}…: {r.ok ? 'done' : r.error || 'failed'}
            </li>
          ))}
        </ul>
      ) : null}

      <div className="admin-rows">
        {shares.map((s) => (
          <div key={s.id} className="admin-row card">
            <input
              type="checkbox"
              checked={selected.has(s.id)}
              onChange={() => toggleSelect(s.id)}
              aria-label={`Select share for ${s.email}`}
            />
            <div className="row-main">
              <span className="row-title">{s.videoTitle || s.videoId}</span>
              <span className="row-meta muted">
                For {s.email} · created {fmtWhen(s.createdAt)} · expires {fmtWhen(s.expiresAt)}
                {s.viewedAt
                  ? ` · ${s.views || 1} view${(s.views || 1) === 1 ? '' : 's'}, last ${fmtWhen(s.lastViewedAt || s.viewedAt)}`
                  : ''}
                {s.plays ? ` · played ${s.plays}×` : ''}
                {typeof s.furthestPercent === 'number' ? ` · watched ${s.furthestPercent}%` : ''}
                {s.bundleId ? (
                  <>
                    {' · '}
                    <a href={`/b/${s.bundleId}`} target="_blank" rel="noreferrer">
                      part of a bundle
                    </a>
                  </>
                ) : null}
                {s.viaPrivateList ? (
                  <>
                    {' · '}
                    <span title="Created via this video's Private list — revoking or deleting it here also removes it from that list.">
                      via Private list
                    </span>
                  </>
                ) : null}
              </span>
            </div>
            {s.status === 'revoked' ? (
              <span className="badge badge-err">Revoked</span>
            ) : s.status === 'expired' ? (
              <span className="badge badge-warn">Expired</span>
            ) : s.completedAt ? (
              <span className="badge badge-ok" title={`Completed ${fmtWhen(s.completedAt)}`}>
                Completed
              </span>
            ) : s.viewedAt ? (
              <span className="badge badge-ok" title={`First viewed ${fmtWhen(s.viewedAt)}`}>
                Viewed
              </span>
            ) : (
              <span className="badge">Not viewed</span>
            )}
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => copy(s.id)}>
              {copiedId === s.id ? <CheckIcon /> : <CopyIcon />}
              {copiedId === s.id ? 'Copied' : 'Copy'}
            </button>
            {s.bundleId ? (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                title="This link's bundle groups every active link for this recipient"
                onClick={() => copyBundle(s.bundleId)}
              >
                {copiedBundleId === s.bundleId ? <CheckIcon /> : <LinkIcon />}
                {copiedBundleId === s.bundleId ? 'Bundle link copied' : 'Bundle link'}
              </button>
            ) : null}
            {mailOn && s.status !== 'revoked' ? (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => resend(s.id)}>
                <MailIcon /> Resend email
              </button>
            ) : null}
            {s.status !== 'revoked' ? (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => extend(s.id)}>
                Extend
              </button>
            ) : null}
            {s.status !== 'revoked' ? (
              <button
                type="button"
                className="btn btn-ghost btn-sm danger"
                onClick={() => revoke(s.id)}
              >
                <XIcon /> Revoke
              </button>
            ) : null}
            {s.status === 'revoked' ? (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => unrevoke(s.id)}>
                Un-revoke
              </button>
            ) : null}
            {s.status === 'revoked' ? (
              <button
                type="button"
                className="btn btn-ghost btn-sm danger"
                onClick={() => purge(s.id)}
              >
                <TrashIcon /> Delete permanently
              </button>
            ) : null}
          </div>
        ))}
        {shares.length === 0 ? <p className="empty">No active share links.</p> : null}
      </div>
    </div>
  );
}

// -------------------------------------------------------------- Settings tab

// Draws the chosen image, centre-cropped to a square, at one size, and returns
// the PNG as base64. The resize happens HERE, in the browser, so the server
// needs no image library — and it re-checks every result anyway
// (lib/appIcon.js), so nothing about this function is trusted.
function renderIconPng(image, size) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  const side = Math.min(image.naturalWidth, image.naturalHeight);
  const sx = (image.naturalWidth - side) / 2;
  const sy = (image.naturalHeight - side) / 2;
  ctx.drawImage(image, sx, sy, side, side, 0, 0, size, size);
  return canvas.toDataURL('image/png').replace(/^data:image\/png;base64,/, '');
}

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('That file could not be read as an image'));
    };
    image.src = url;
  });
}

function AppIconCard() {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  // Changes after a save or reset, so the preview is refetched.
  const [bust, setBust] = useState(0);

  async function choose(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setStatus('');
    setBusy(true);
    try {
      const image = await loadImage(file);
      if (Math.min(image.naturalWidth, image.naturalHeight) < 512) {
        throw new Error('Choose an image at least 512 pixels on its shorter side');
      }
      const icons = {};
      for (const size of [180, 192, 512]) icons[size] = renderIconPng(image, size);
      await api('/api/admin/app-icon', { method: 'PUT', body: { icons } });
      setStatus('Saved. New installs use it now; installed apps pick it up when the browser next checks.');
      setBust(Date.now());
    } catch (err) {
      setStatus(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function reset() {
    setStatus('');
    setBusy(true);
    try {
      await api('/api/admin/app-icon', { method: 'DELETE' });
      setStatus('Back to the built-in icon.');
      setBust(Date.now());
    } catch (err) {
      setStatus(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card card-pad">
      <h2 className="section-title">App icon</h2>
      <p className="muted">
        The picture on a phone&apos;s home screen when the portal is installed, and the podcast cover. Any
        image works — it is cropped to a square from the centre. PNG output only.
      </p>
      <div className="inline-form">
        <img
          src={`/api/app-icon/192?preview=${bust}`}
          alt="Current app icon"
          width={48}
          height={48}
          className="app-icon-preview"
        />
        <label className="btn btn-primary btn-sm" aria-disabled={busy}>
          {busy ? 'Working…' : 'Choose image'}
          <input type="file" accept="image/*" hidden disabled={busy} onChange={choose} />
        </label>
        <button type="button" className="btn btn-sm" disabled={busy} onClick={reset}>
          Reset to default
        </button>
        {status ? <span className="muted">{status}</span> : null}
      </div>
    </div>
  );
}

function SettingsTab({ pushOn }) {
  const [siteName, setSiteName] = useState('');
  const [siteNameStatus, setSiteNameStatus] = useState('');
  const [homeCount, setHomeCount] = useState('');
  const [countStatus, setCountStatus] = useState('');
  const [theme, setTheme] = useState(null);
  const [custom, setCustom] = useState(null);
  const [paletteStatus, setPaletteStatus] = useState('');
  const [bTitle, setBTitle] = useState('');
  const [bBody, setBBody] = useState('');
  const [bStatus, setBStatus] = useState('');
  const [wmDefault, setWmDefault] = useState(false);
  const [wmExempt, setWmExempt] = useState([]);
  const [wmNewExempt, setWmNewExempt] = useState('');
  const [wmStatus, setWmStatus] = useState('');
  const [geoEnforcement, setGeoEnforcement] = useState(false);
  const [geoWhitelist, setGeoWhitelist] = useState([]);
  const [geoStatus, setGeoStatus] = useState('');
  const [adminGeoEnforcement, setAdminGeoEnforcement] = useState(false);
  const [adminGeoWhitelist, setAdminGeoWhitelist] = useState([]);
  const [adminGeoStatus, setAdminGeoStatus] = useState('');
  const [adminGeoBypassEmails, setAdminGeoBypassEmails] = useState([]);
  const [recountBusy, setRecountBusy] = useState(false);
  const [recountStatus, setRecountStatus] = useState('');

  // Rebuilds the thumbs-up/down totals from the votes themselves. New votes
  // cannot drift any more (one Redis script writes a vote and its counters),
  // so this is for totals written before that — see
  // pages/api/admin/rating-recount.js.
  async function recountRatings() {
    setRecountBusy(true);
    setRecountStatus('');
    try {
      const data = await api('/api/admin/rating-recount', { method: 'POST' });
      setRecountStatus(
        `Recounted ${data.votes} vote${data.votes === 1 ? '' : 's'} from ${data.viewers} viewer${data.viewers === 1 ? '' : 's'}.`
      );
    } catch (err) {
      setRecountStatus(err.message);
    } finally {
      setRecountBusy(false);
    }
  }

  useEffect(() => {
    api('/api/admin/settings')
      .then((d) => {
        setSiteName(d.siteName || '');
        setHomeCount(String(d.homeCount));
        setWmDefault(Boolean(d.watermarkDefault));
        setWmExempt(d.watermarkExempt || []);
        setGeoEnforcement(Boolean(d.geoEnforcement));
        setGeoWhitelist(d.geoWhitelist || []);
        setAdminGeoEnforcement(Boolean(d.adminGeoEnforcement));
        setAdminGeoWhitelist(d.adminGeoWhitelist || []);
        setAdminGeoBypassEmails(d.adminGeoBypassEmails || []);
      })
      .catch(() => {});
    fetch('/api/theme')
      .then((r) => (r.ok ? r.json() : null))
      .then((t) => {
        const valid = validateTheme(t);
        if (valid) {
          setTheme(valid);
          setCustom(valid.colors);
        }
      })
      .catch(() => {});
  }, []);

  async function saveSiteName(e) {
    e.preventDefault();
    setSiteNameStatus('');
    try {
      const data = await api('/api/admin/settings', { method: 'POST', body: { siteName } });
      setSiteName(data.siteName);
      // The name is server-rendered into the header and tab title, so the page
      // has to reload to show it — saying so beats looking broken.
      setSiteNameStatus('Saved — reload to see it in the header.');
    } catch (err) {
      setSiteNameStatus(err.message);
    }
  }

  async function saveCount(e) {
    e.preventDefault();
    setCountStatus('');
    try {
      const data = await api('/api/admin/settings', {
        method: 'POST',
        body: { homeCount: Number(homeCount) },
      });
      setHomeCount(String(data.homeCount));
      setCountStatus('Saved.');
    } catch (err) {
      setCountStatus(err.message);
    }
  }

  async function savePalette(next) {
    setPaletteStatus('');
    try {
      const saved = await api('/api/theme', { method: 'POST', body: next });
      setTheme(saved);
      setCustom(saved.colors);
      applyTheme(saved);
      try {
        localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify(saved));
      } catch {}
      setPaletteStatus(`Palette "${saved.name}" applied for all visitors.`);
    } catch (err) {
      setPaletteStatus(err.message);
    }
  }

  async function toggleWmDefault(on) {
    setWmStatus('');
    try {
      const data = await api('/api/admin/settings', { method: 'POST', body: { watermarkDefault: on } });
      setWmDefault(Boolean(data.watermarkDefault));
      setWmStatus('Saved.');
    } catch (err) {
      setWmStatus(err.message);
    }
  }

  async function addWmExempt(e) {
    e.preventDefault();
    const target = wmNewExempt.trim();
    if (!target) return;
    setWmStatus('');
    try {
      const data = await api('/api/admin/settings', {
        method: 'POST',
        body: { addWatermarkExempt: target },
      });
      setWmExempt(data.exempt || []);
      setWmNewExempt('');
    } catch (err) {
      setWmStatus(err.message);
    }
  }

  async function removeWmExempt(target) {
    try {
      await api('/api/admin/settings', { method: 'DELETE', body: { removeWatermarkExempt: target } });
      setWmExempt((list) => list.filter((e) => e !== target));
    } catch {}
  }

  async function toggleGeoEnforcement(on) {
    setGeoStatus('');
    try {
      const data = await api('/api/admin/settings', { method: 'POST', body: { geoEnforcement: on } });
      setGeoEnforcement(Boolean(data.geoEnforcement));
      setGeoStatus('Saved.');
    } catch (err) {
      setGeoStatus(err.message);
    }
  }

  async function toggleAdminGeoEnforcement(on) {
    setAdminGeoStatus('');
    try {
      const data = await api('/api/admin/settings', {
        method: 'POST',
        body: { adminGeoEnforcement: on },
      });
      setAdminGeoEnforcement(Boolean(data.adminGeoEnforcement));
      setAdminGeoStatus('Saved.');
    } catch (err) {
      setAdminGeoStatus(err.message);
    }
  }

  async function broadcast(e) {
    e.preventDefault();
    setBStatus('Sending…');
    try {
      const data = await api('/api/admin/broadcast', {
        method: 'POST',
        body: { title: bTitle, body: bBody },
      });
      setBStatus(`Sent to ${data.sent} devices${data.pruned ? ` (${data.pruned} stale pruned)` : ''}.`);
      setBTitle('');
      setBBody('');
    } catch (err) {
      setBStatus(err.message);
    }
  }

  return (
    <div className="tab-body">
      <div className="card card-pad">
        <h2 className="section-title">Site name</h2>
        <form className="inline-form" onSubmit={saveSiteName}>
          <label className="field-inline">
            Shown in the header, the browser tab and the installed app
            <input
              className="input"
              type="text"
              maxLength={MAX_SITE_NAME_LENGTH}
              placeholder={DEFAULT_SITE_NAME}
              value={siteName}
              onChange={(e) => setSiteName(e.target.value)}
            />
          </label>
          <button type="submit" className="btn btn-primary btn-sm">
            Save
          </button>
          {siteNameStatus ? <span className="muted">{siteNameStatus}</span> : null}
        </form>
        <p className="muted">
          Leave it empty to go back to &ldquo;{DEFAULT_SITE_NAME}&rdquo;. Applies to every visitor,
          no redeploy needed. Installed apps re-fetch the manifest, so they pick up a rename too —
          though when the new name appears on a home screen is up to the OS (immediately on Chrome
          desktop; Android can lag a day or so; iOS keeps the install-time name until the app is
          re-added).
        </p>
      </div>

      <AppIconCard />

      <div className="card card-pad">
        <h2 className="section-title">Homepage</h2>
        <form className="inline-form" onSubmit={saveCount}>
          <label className="field-inline">
            Max videos on the homepage
            <input
              className="input input-narrow"
              type="number"
              min={1}
              max={200}
              value={homeCount}
              onChange={(e) => setHomeCount(e.target.value)}
            />
          </label>
          <button type="submit" className="btn btn-primary btn-sm">
            Save
          </button>
          {countStatus ? <span className="muted">{countStatus}</span> : null}
        </form>
      </div>

      <div className="card card-pad">
        <h2 className="section-title">Color palette</h2>
        <p className="muted">Applied to all visitors, live — no redeploy.</p>
        <div className="palette-grid">
          {PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              className={theme?.name === p.name ? 'swatch active' : 'swatch'}
              style={{ background: p.colors.bg }}
              onClick={() => savePalette(p)}
              title={p.name}
            >
              <span className="swatch-dot" style={{ background: p.colors.accent }} />
              <span className="swatch-dot" style={{ background: p.colors.accent2 }} />
              <span className="swatch-name" style={{ color: p.colors.text }}>
                {p.name}
              </span>
            </button>
          ))}
        </div>
        {custom ? (
          <form
            className="hex-grid"
            onSubmit={(e) => {
              e.preventDefault();
              savePalette({ name: 'custom', colors: custom });
            }}
          >
            {COLOR_KEYS.map((key) => (
              <label key={key} className="hexfield">
                <span className="muted">{key}</span>
                <input
                  className="input"
                  value={custom[key]}
                  onChange={(e) => setCustom({ ...custom, [key]: e.target.value })}
                  pattern="#[0-9a-fA-F]{6}"
                />
              </label>
            ))}
            <button type="submit" className="btn btn-primary btn-sm">
              Apply custom palette
            </button>
          </form>
        ) : null}
        {paletteStatus ? <p className="muted">{paletteStatus}</p> : null}
      </div>

      {pushOn ? (
        <div className="card card-pad">
          <h2 className="section-title">Push broadcast</h2>
          <form className="stack-form" onSubmit={broadcast}>
            <input
              className="input"
              placeholder="Title"
              maxLength={80}
              required
              value={bTitle}
              onChange={(e) => setBTitle(e.target.value)}
            />
            <textarea
              className="textarea"
              rows={2}
              placeholder="Message (optional)"
              maxLength={200}
              value={bBody}
              onChange={(e) => setBBody(e.target.value)}
            />
            <button type="submit" className="btn btn-primary btn-sm">
              Send to all opted-in devices
            </button>
            {bStatus ? <span className="muted">{bStatus}</span> : null}
          </form>
        </div>
      ) : null}

      <div className="card card-pad">
        <h2 className="section-title">Viewer watermark</h2>
        <p className="muted">
          Overlays the viewer&apos;s email on playback for traceability. The global
          default set here can be overridden per video (Videos tab) or per share
          link (share forms) — the most specific choice wins, and an exempted
          viewer never sees a watermark regardless of any other setting.
        </p>
        <label className="field-inline">
          <input
            type="checkbox"
            checked={wmDefault}
            onChange={(e) => toggleWmDefault(e.target.checked)}
          />
          Watermark by default
        </label>
        <form className="inline-form" onSubmit={addWmExempt}>
          <input
            className="input"
            type="email"
            placeholder="Exempt viewer email"
            value={wmNewExempt}
            onChange={(e) => setWmNewExempt(e.target.value)}
          />
          <button type="submit" className="btn btn-primary btn-sm">
            Exempt
          </button>
        </form>
        <div className="chips">
          {wmExempt.map((email) => (
            <span key={email} className="chip">
              {email}
              <button
                type="button"
                className="btn-icon"
                title="Remove exemption"
                onClick={() => removeWmExempt(email)}
              >
                <XIcon width={12} height={12} />
              </button>
            </span>
          ))}
          {wmExempt.length === 0 ? <span className="muted">No exemptions.</span> : null}
        </div>
        {wmStatus ? <p className="muted">{wmStatus}</p> : null}
      </div>

      <div className="card card-pad">
        <h2 className="section-title">Geo location whitelist — viewers</h2>
        <p className="muted">
          Restricts viewer access (and share/bundle links) to countries in{' '}
          <code>GEO_WHITELIST</code>, a Vercel environment variable — edit it there, then redeploy.
          Off by default.
        </p>
        <label className="field-inline">
          <input
            type="checkbox"
            checked={geoEnforcement}
            onChange={(e) => toggleGeoEnforcement(e.target.checked)}
          />
          Enforce viewer geo whitelist
        </label>
        <div className="chips">
          {geoWhitelist.map((c) => (
            <span key={c} className="chip">
              {c}
            </span>
          ))}
          {geoWhitelist.length === 0 ? (
            <span className="muted">No countries configured — enforcement is inert.</span>
          ) : null}
        </div>
        {geoStatus ? <p className="muted">{geoStatus}</p> : null}
      </div>

      <div className="card card-pad">
        <h2 className="section-title">Geo location whitelist — admins</h2>
        <p className="muted">
          Separate whitelist for admin access, from <code>ADMIN_GEO_WHITELIST</code> (also a Vercel
          environment variable). Kept independent from the viewer whitelist above so a traveling
          admin is never locked out by it — and if this whitelist itself ever locks an admin out,
          it can still be fixed directly in Vercel without needing this page. Off by default.
        </p>
        <label className="field-inline">
          <input
            type="checkbox"
            checked={adminGeoEnforcement}
            onChange={(e) => toggleAdminGeoEnforcement(e.target.checked)}
          />
          Enforce admin geo whitelist
        </label>
        <div className="chips">
          {adminGeoWhitelist.map((c) => (
            <span key={c} className="chip">
              {c}
            </span>
          ))}
          {adminGeoWhitelist.length === 0 ? (
            <span className="muted">No countries configured — enforcement is inert.</span>
          ) : null}
        </div>
        {adminGeoStatus ? <p className="muted">{adminGeoStatus}</p> : null}
        <p className="muted" style={{ marginTop: '0.75rem' }}>
          <code>ADMIN_GEO_BYPASS_EMAILS</code> (Vercel env var) lists admin emails that always skip
          this check, regardless of country or the toggle above — a standing safety net to arm
          before traveling, not an in-the-moment fix, since it needs a redeploy to take effect.
        </p>
        <div className="chips">
          {adminGeoBypassEmails.map((e) => (
            <span key={e} className="chip">
              {e}
            </span>
          ))}
          {adminGeoBypassEmails.length === 0 ? (
            <span className="muted">No bypass emails configured.</span>
          ) : null}
        </div>
      </div>

      <div className="card card-pad">
        <h2 className="section-title">Rating totals</h2>
        <p className="muted">
          Rebuilds the 👍/👎 totals on the Videos tab from the votes themselves. A vote and its total
          are now written together, so they cannot disagree; this corrects totals written before
          that. Safe to run any time.
        </p>
        <div className="inline-form">
          <button
            type="button"
            className="btn btn-sm"
            disabled={recountBusy}
            onClick={recountRatings}
          >
            {recountBusy ? 'Recounting…' : 'Recount ratings'}
          </button>
          {recountStatus ? <span className="muted">{recountStatus}</span> : null}
        </div>
      </div>

      <div className="card card-pad">
        <h2 className="section-title">Content protection</h2>
        <p className="muted">
          Every play uses a signed, time-limited bunny.net embed token generated fresh per request —
          there is no permanent public URL. Thumbnails are CDN token-signed. For full lockdown,
          enable <strong>Block Direct URL File Access</strong> on the library&apos;s Security tab in
          bunny.net, and keep Auth0 sign-ups disabled so nobody can self-register as an approved
          email.
        </p>
      </div>
    </div>
  );
}

// -------------------------------------------------------------- Activity tab

function ActivityTab() {
  const [actions, setActions] = useState(null);

  useEffect(() => {
    api('/api/admin/audit')
      .then((d) => setActions(d.actions || []))
      .catch(() => setActions([]));
  }, []);

  if (actions === null) return <p className="muted">Loading…</p>;
  return (
    <div className="tab-body">
      <div className="admin-rows">
        {actions.map((a, i) => (
          <div key={i} className="admin-row card audit-row">
            <div className="row-main">
              <span className="row-title">
                {a.action} {a.detail ? <span className="muted">— {a.detail}</span> : null}
              </span>
              <span className="row-meta muted">
                {a.actor} · {fmtWhen(a.at)}
              </span>
            </div>
          </div>
        ))}
        {actions.length === 0 ? <p className="empty">No recorded actions yet.</p> : null}
      </div>
    </div>
  );
}

// ------------------------------------------------------------- Analytics tab

function AnalyticsTab({ shareRollup }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api('/api/admin/analytics')
      .then(setData)
      .catch((err) => setError(err.message));
  }, []);

  if (error) return <p className="error-text">{error}</p>;
  if (!data) return <p className="muted">Loading…</p>;

  const max = Math.max(1, ...data.chart.map((d) => d.views));
  const sharePerformance = Object.entries(shareRollup || {})
    .map(([videoId, stats]) => ({ videoId, ...stats }))
    .sort((a, b) => b.shares - a.shares || b.views - a.views);
  return (
    <div className="tab-body">
      <div className="stat-cards">
        <div className="stat card card-pad">
          <span className="stat-num">{data.totalViews}</span>
          <span className="stat-label">Total views</span>
        </div>
        {/* bunny's 30-day figures cover the whole library, so a group-scoped
            caller — whose totals cover only their videos — does not get them. */}
        {data.libraryWide === false ? null : (
          <>
            <div className="stat card card-pad">
              <span className="stat-num">{data.views30}</span>
              <span className="stat-label">Views (30 days)</span>
            </div>
            <div className="stat card card-pad">
              <span className="stat-num">{data.watchHours}</span>
              <span className="stat-label">Watch hours (30 days)</span>
            </div>
          </>
        )}
        <div className="stat card card-pad">
          <span className="stat-num">{data.videoCount}</span>
          <span className="stat-label">Videos</span>
        </div>
      </div>
      {data.truncated ? (
        <p className="muted">
          Total views and most-watched cover the newest {data.covered} videos, not the whole
          library.
        </p>
      ) : null}

      {data.libraryWide === false ? null : (
        <div className="card card-pad">
          <h2 className="section-title">Views — last 30 days</h2>
          <div className="barchart">
            {data.chart.map((d) => (
              <span
                key={d.date}
                className="bar"
                style={{ height: `${(d.views / max) * 100}%` }}
                title={`${d.date}: ${d.views} views`}
              />
            ))}
          </div>
        </div>
      )}

      <div className="card card-pad">
        <h2 className="section-title">Most watched</h2>
        {data.top.map((t) => (
          <div key={t.guid} className="top-row">
            <span>{t.title}</span>
            <span className="muted">{t.views} views</span>
          </div>
        ))}
        {data.top.length === 0 ? <p className="empty">No stats yet.</p> : null}
      </div>

      <div className="card card-pad">
        <h2 className="section-title">Share performance by video</h2>
        <p className="muted">
          Rolled up from existing share tracking — reads no new data, adds no new
          tracking. Sorted by shares.
        </p>
        {sharePerformance.map((v) => (
          <div key={v.videoId} className="top-row">
            <span>{v.videoTitle}</span>
            <span className="muted">
              {v.shares} share{v.shares === 1 ? '' : 's'} · {v.uniqueRecipients} recipient
              {v.uniqueRecipients === 1 ? '' : 's'} · {v.views} view{v.views === 1 ? '' : 's'} ·{' '}
              {v.started} started · {v.completed} completed ({Math.round(v.completionRate * 100)}%) ·{' '}
              {v.avgProgress}% avg progress
            </span>
          </div>
        ))}
        {sharePerformance.length === 0 ? <p className="empty">No shares yet.</p> : null}
      </div>
    </div>
  );
}

// ----------------------------------------------------------------- Roles tab

// Checkbox grid over the capability catalog. `allowed` is the set the current
// actor may hand out — anything outside it renders disabled, so the
// no-escalation rule the API enforces is visible in the UI instead of only
// showing up as a 403.
function CapabilityPicker({ catalog, selected, onToggle, allowed }) {
  const groups = useMemo(() => {
    const out = new Map();
    for (const item of catalog) {
      if (!out.has(item.group)) out.set(item.group, []);
      out.get(item.group).push(item);
    }
    return [...out.entries()];
  }, [catalog]);

  return (
    <div className="field-block">
      {groups.map(([groupName, items]) => (
        <div key={groupName} className="field-block">
          <span className="muted">{groupName}</span>
          {items.map((item) => {
            const permitted = allowed.has(item.cap);
            return (
              <label key={item.cap} className="field-row" title={permitted ? '' : 'Outside your own capabilities'}>
                <input
                  type="checkbox"
                  checked={selected.has(item.cap)}
                  disabled={!permitted}
                  onChange={() => onToggle(item.cap)}
                />
                <span>{item.label}</span>
                <code className="muted">{item.cap}</code>
              </label>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function RolesTab({ viewers, owner }) {
  const [roles, setRoles] = useState([]);
  const [assignments, setAssignments] = useState({});
  const [catalog, setCatalog] = useState([]);
  const [actorCaps, setActorCaps] = useState([]);
  const [status, setStatus] = useState('');
  const [newName, setNewName] = useState('');
  const [newCaps, setNewCaps] = useState(new Set());
  const [editing, setEditing] = useState(null);
  const [assignEmail, setAssignEmail] = useState('');
  const [assignRoles, setAssignRoles] = useState(new Set());
  const [busy, setBusy] = useState(false);
  // Group limits (lib/staffScopeRules.js): email -> group ids, the groups one
  // can name, and whether limits can be set at all (they need group gating).
  const [scopes, setScopes] = useState({});
  const [scopeGroupList, setScopeGroupList] = useState([]);
  const [scopesAvailable, setScopesAvailable] = useState(false);
  const [limited, setLimited] = useState(false);
  const [limitTo, setLimitTo] = useState(new Set());

  const load = useCallback(async () => {
    try {
      const data = await api('/api/admin/roles');
      setRoles(data.roles || []);
      setAssignments(data.assignments || {});
      setCatalog(data.catalog || []);
      setActorCaps(data.actor?.capabilities || []);
      setScopes(data.scopes || {});
      setScopeGroupList(data.scopeGroups || []);
      setScopesAvailable(Boolean(data.scopesAvailable));
    } catch (err) {
      setStatus(err.message);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const allowed = useMemo(() => new Set(actorCaps), [actorCaps]);
  const roleById = useMemo(() => Object.fromEntries(roles.map((r) => [r.id, r])), [roles]);

  function toggleIn(setter) {
    return (value) =>
      setter((prev) => {
        const next = new Set(prev);
        if (next.has(value)) next.delete(value);
        else next.add(value);
        return next;
      });
  }

  async function create(e) {
    e.preventDefault();
    if (!newName.trim()) return;
    setBusy(true);
    setStatus('');
    try {
      await api('/api/admin/roles', {
        method: 'POST',
        body: { name: newName, capabilities: [...newCaps] },
      });
      setNewName('');
      setNewCaps(new Set());
      load();
    } catch (err) {
      setStatus(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function saveEdit() {
    if (!editing) return;
    setBusy(true);
    setStatus('');
    try {
      await api('/api/admin/roles', {
        method: 'PUT',
        body: { id: editing.id, name: editing.name, capabilities: [...editing.caps] },
      });
      setEditing(null);
      load();
    } catch (err) {
      setStatus(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function remove(role) {
    const holders = Object.entries(assignments).filter(([, ids]) => ids.includes(role.id)).length;
    const warning = holders
      ? `Delete the role "${role.name}"? ${holders} ${holders === 1 ? 'person' : 'people'} will lose it.`
      : `Delete the role "${role.name}"?`;
    if (!window.confirm(warning)) return;
    try {
      await api(`/api/admin/roles?id=${encodeURIComponent(role.id)}`, { method: 'DELETE' });
      load();
    } catch (err) {
      setStatus(err.message);
    }
  }

  async function saveAssignment(e) {
    e.preventDefault();
    const email = assignEmail.trim();
    if (!email) return;
    setBusy(true);
    setStatus('');
    try {
      await api('/api/admin/roles', {
        method: 'PATCH',
        body: {
          email,
          roleIds: [...assignRoles],
          // Leave the limit alone when limits can't be set here at all.
          ...(scopesAvailable || !limited ? { scope: limited ? [...limitTo] : null } : {}),
        },
      });
      setStatus(`Saved roles for ${email}.`);
      setAssignEmail('');
      setAssignRoles(new Set());
      load();
    } catch (err) {
      setStatus(err.message);
    } finally {
      setBusy(false);
    }
  }

  // Loading an existing assignment into the editor when an email is picked.
  function pickAssignee(email) {
    setAssignEmail(email);
    setAssignRoles(new Set(assignments[email] || []));
    const scope = scopes[email.trim().toLowerCase()];
    setLimited(Array.isArray(scope));
    setLimitTo(new Set(scope || []));
  }

  return (
    <div className="tab-body">
      {status ? <p className="error-text">{status}</p> : null}

      <div className="card card-pad notice">
        <p>
          Roles grant capabilities to people who are <strong>not</strong> in <code>ADMIN_EMAILS</code>.
          Accounts in that env var are owners: they always hold every capability, cannot be demoted
          from here, and changing that list still needs an env edit and a redeploy.
          {owner ? null : ' You can only grant capabilities you hold yourself.'}
        </p>
      </div>

      <div className="card card-pad">
        <h2 className="section-title">Roles</h2>
        {roles.length === 0 ? <p className="empty">No roles yet.</p> : null}
        <div className="admin-rows">
          {roles.map((role) => {
            const holders = Object.entries(assignments)
              .filter(([, ids]) => ids.includes(role.id))
              .map(([email]) => email);
            const isEditing = editing?.id === role.id;
            return (
              <div key={role.id} className="admin-row">
                <div className="row-main">
                  {isEditing ? (
                    <>
                      <input
                        className="input"
                        value={editing.name}
                        onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                        aria-label="Role name"
                      />
                      <CapabilityPicker
                        catalog={catalog}
                        selected={editing.caps}
                        allowed={allowed}
                        onToggle={(cap) =>
                          setEditing((prev) => {
                            const next = new Set(prev.caps);
                            if (next.has(cap)) next.delete(cap);
                            else next.add(cap);
                            return { ...prev, caps: next };
                          })
                        }
                      />
                      <div className="field-row">
                        <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={saveEdit}>
                          Save
                        </button>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(null)}>
                          Cancel
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <span className="row-title">{role.name}</span>
                      <div className="chips">
                        {role.capabilities.length === 0 ? (
                          <span className="muted">no capabilities</span>
                        ) : (
                          role.capabilities.map((cap) => (
                            <span key={cap} className="chip">
                              {cap}
                            </span>
                          ))
                        )}
                      </div>
                      <span className="row-meta muted">
                        {holders.length ? `Held by ${holders.join(', ')}` : 'Held by nobody'}
                      </span>
                    </>
                  )}
                </div>
                {isEditing ? null : (
                  <div className="row-meta">
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => setEditing({ id: role.id, name: role.name, caps: new Set(role.capabilities) })}
                    >
                      Edit
                    </button>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => remove(role)}>
                      Delete
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <div className="card card-pad">
        <h2 className="section-title">New role</h2>
        <form className="stack-form" onSubmit={create}>
          <input
            className="input"
            placeholder="Role name, e.g. Producer"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            aria-label="New role name"
          />
          <CapabilityPicker
            catalog={catalog}
            selected={newCaps}
            allowed={allowed}
            onToggle={toggleIn(setNewCaps)}
          />
          <button type="submit" className="btn btn-primary" disabled={busy || !newName.trim()}>
            Create role
          </button>
        </form>
      </div>

      <div className="card card-pad">
        <h2 className="section-title">Who holds what</h2>
        <form className="stack-form" onSubmit={saveAssignment}>
          <div className="field-row">
            <select
              className="select"
              value={assignEmail}
              onChange={(e) => pickAssignee(e.target.value)}
              aria-label="Person"
            >
              <option value="">Pick an approved viewer…</option>
              {viewers.map((v) => (
                <option key={v.email} value={v.email}>
                  {v.email}
                </option>
              ))}
            </select>
            <input
              className="input"
              placeholder="…or type any email"
              value={assignEmail}
              onChange={(e) => pickAssignee(e.target.value)}
              aria-label="Email to assign roles to"
            />
          </div>
          {roles.length === 0 ? (
            <p className="muted">Create a role first.</p>
          ) : (
            <div className="field-block">
              {roles.map((role) => (
                <label key={role.id} className="field-row">
                  <input
                    type="checkbox"
                    checked={assignRoles.has(role.id)}
                    onChange={() => toggleIn(setAssignRoles)(role.id)}
                  />
                  <span>{role.name}</span>
                  <code className="muted">{role.capabilities.join(', ') || 'no capabilities'}</code>
                </label>
              ))}
            </div>
          )}
          <label className="field-row">
            <input
              type="checkbox"
              checked={limited}
              disabled={!scopesAvailable && !limited}
              onChange={(e) => setLimited(e.target.checked)}
            />
            <span>
              Limit to certain groups{' '}
              <span className="muted">
                — their roles then reach only these groups, their members and the videos those
                groups grant. Settings, roles, the activity log and broadcasts are never available
                with a limit.
                {scopesAvailable ? '' : ' Needs group content gating (GROUP_CONTENT_GATING=1).'}
              </span>
            </span>
          </label>
          {limited ? (
            <div className="field-block" style={{ paddingLeft: '1.5rem' }}>
              {scopeGroupList.map((g) => (
                <label key={g.id} className="field-row">
                  <input type="checkbox" checked={limitTo.has(g.id)} onChange={() => toggleIn(setLimitTo)(g.id)} />
                  <span>{g.name}</span>
                </label>
              ))}
            </div>
          ) : null}
          <button
            type="submit"
            className="btn btn-primary"
            disabled={busy || !assignEmail.trim() || (limited && limitTo.size === 0 && assignRoles.size > 0)}
          >
            Save roles for this person
          </button>
        </form>

        <div className="admin-rows">
          {Object.keys(assignments).length === 0 ? (
            <p className="empty">Nobody holds a role yet.</p>
          ) : (
            Object.entries(assignments)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([email, ids]) => (
                <div key={email} className="admin-row">
                  <div className="row-main">
                    <span className="row-title">{email}</span>
                    <div className="chips">
                      {ids.map((id) => (
                        <span key={id} className="chip">
                          {roleById[id]?.name || id}
                        </span>
                      ))}
                      {Array.isArray(scopes[email]) ? (
                        <span className="chip" title="Their roles reach only these groups">
                          Limited to{' '}
                          {scopes[email].length
                            ? scopes[email].map((gid) => scopeGroupList.find((g) => g.id === gid)?.name || gid).join(', ')
                            : 'no groups'}
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <div className="row-meta">
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => pickAssignee(email)}>
                      Edit
                    </button>
                  </div>
                </div>
              ))
          )}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Groups tab

function GroupsTab({ viewers, videos, collections }) {
  const [groups, setGroups] = useState([]);
  const [gating, setGating] = useState({ enabled: false, defaultAccess: 'open' });
  const [status, setStatus] = useState('');
  const [newName, setNewName] = useState('');
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState(false);
  // Membership is a separate capability from managing the group registry
  // (see pages/api/admin/groups.js). The server decides; this only hides an
  // editor that would 403 anyway, and a member list it did not send.
  const [canEditMembers, setCanEditMembers] = useState(false);
  // False for group-scoped staff: they change who is in their groups, never
  // a group itself (a scope IS what its groups grant).
  const [canEditGroups, setCanEditGroups] = useState(true);

  const load = useCallback(async () => {
    try {
      const data = await api('/api/admin/groups');
      setGroups(data.groups || []);
      setCanEditMembers(Boolean(data.canEditMembers));
      setCanEditGroups(data.canEditGroups !== false);
      setGating(data.gating || { enabled: false, defaultAccess: 'open' });
    } catch (err) {
      setStatus(err.message);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  async function create(e) {
    e.preventDefault();
    if (!newName.trim()) return;
    setBusy(true);
    setStatus('');
    try {
      await api('/api/admin/groups', { method: 'POST', body: { name: newName } });
      setNewName('');
      load();
    } catch (err) {
      setStatus(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function saveEdit() {
    if (!editing) return;
    setBusy(true);
    setStatus('');
    try {
      if (canEditGroups) {
        await api('/api/admin/groups', {
          method: 'PUT',
          body: {
            id: editing.id,
            name: editing.name,
            collectionIds: [...editing.collectionIds],
            videoIds: [...editing.videoIds],
          },
        });
      }
      // Membership is a separate capability (see pages/api/admin/groups.js).
      // Without it the scope edit above still saves; only the member list is
      // left alone, rather than the whole save failing on a 403.
      if (canEditMembers) {
        const result = await api('/api/admin/groups', {
          method: 'PATCH',
          body: { action: 'set-members', groupId: editing.id, emails: [...editing.members] },
        });
        // Refusals are shown, never swallowed: an address that is not an
        // approved viewer is silently absent otherwise, and an admin can
        // believe somebody is in a group for months.
        const notes = [];
        if (result?.unknown?.length) {
          notes.push(`not approved viewers: ${result.unknown.join(', ')}`);
        }
        if (result?.invalid?.length) notes.push(`not valid addresses: ${result.invalid.join(', ')}`);
        if (result?.refused?.length) {
          notes.push(
            `kept, because leaving would put them in no group — remove them from the Viewers tab instead: ${result.refused.join(', ')}`
          );
        }
        setStatus(notes.join(' · '));
      }
      setEditing(null);
      load();
    } catch (err) {
      setStatus(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function remove(group) {
    if (
      !window.confirm(
        `Delete the group "${group.name}"? Its ${group.memberCount} members keep their access.`
      )
    ) {
      return;
    }
    try {
      await api(`/api/admin/groups?id=${encodeURIComponent(group.id)}`, { method: 'DELETE' });
      load();
    } catch (err) {
      setStatus(err.message);
    }
  }

  async function setDefaultAccess(value) {
    setStatus('');
    try {
      const data = await api('/api/admin/groups', {
        method: 'PATCH',
        body: { action: 'set-default-access', defaultAccess: value },
      });
      setGating((prev) => ({ ...prev, defaultAccess: data.defaultAccess }));
    } catch (err) {
      setStatus(err.message);
    }
  }

  function toggleInEditing(field, value) {
    setEditing((prev) => {
      const next = new Set(prev[field]);
      if (next.has(value)) next.delete(value);
      else next.add(value);
      return { ...prev, [field]: next };
    });
  }

  return (
    <div className="tab-body">
      {status ? <p className="error-text">{status}</p> : null}

      <div className="card card-pad notice">
        <h2 className="section-title">Content gating</h2>
        {gating.enabled ? (
          <>
            <p>
              <span className="badge badge-ok">On</span> Each group&apos;s scope is enforced.
              A viewer in one or more groups sees only the union of those groups&apos; collections
              and videos — on the homepage, in collection filters, and on direct
              <code> /watch/… </code> links alike. A group scoped to nothing grants nothing.
            </p>
            {canEditGroups ? (
            <div className="field-row">
              <span>Viewers in no group see:</span>
              <label className="field-row">
                <input
                  type="radio"
                  name="groupDefaultAccess"
                  checked={gating.defaultAccess !== 'closed'}
                  onChange={() => setDefaultAccess('open')}
                />
                <span>the whole library</span>
              </label>
              <label className="field-row">
                <input
                  type="radio"
                  name="groupDefaultAccess"
                  checked={gating.defaultAccess === 'closed'}
                  onChange={() => setDefaultAccess('closed')}
                />
                <span>nothing</span>
              </label>
            </div>
            ) : null}
          </>
        ) : (
          <p>
            <span className="badge badge-warn">Off</span> Groups are membership bookkeeping only —
            scopes are recorded but change nobody&apos;s library. Set{' '}
            <code>GROUP_CONTENT_GATING=1</code> and redeploy to enforce them.
          </p>
        )}
        <p className="muted">
          Share links are never group-gated: a share is an explicit per-recipient grant for one
          video, and its recipients need not be approved viewers at all.
        </p>
      </div>

      <div className="card card-pad">
        <h2 className="section-title">Groups</h2>
        {groups.length === 0 ? <p className="empty">No groups yet.</p> : null}
        <div className="admin-rows">
          {groups.map((group) => {
            const isEditing = editing?.id === group.id;
            if (!isEditing) {
              return (
                <div key={group.id} className="admin-row">
                  <div className="row-main">
                    <span className="row-title">{group.name}</span>
                    <span className="row-meta muted">
                      {group.memberCount} {group.memberCount === 1 ? 'member' : 'members'} ·{' '}
                      {group.collectionIds.length} collections · {group.videoIds.length} videos
                    </span>
                    {/* Addresses only for a caller who may read the viewer
                        list; everyone else sees the count above. */}
                    {group.members ? (
                      <div className="chips">
                        {group.members.slice(0, 8).map((email) => (
                          <span key={email} className="chip">
                            {email}
                          </span>
                        ))}
                        {group.members.length > 8 ? (
                          <span className="muted">+{group.members.length - 8} more</span>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                  <div className="row-meta">
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() =>
                        setEditing({
                          id: group.id,
                          name: group.name,
                          members: new Set(group.members || []),
                          collectionIds: new Set(group.collectionIds),
                          videoIds: new Set(group.videoIds),
                        })
                      }
                    >
                      Edit
                    </button>
                    {canEditGroups ? (
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => remove(group)}>
                        Delete
                      </button>
                    ) : null}
                  </div>
                </div>
              );
            }
            return (
              <div key={group.id} className="admin-row">
                <div className="row-main">
                  <input
                    className="input"
                    value={editing.name}
                    onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                    aria-label="Group name"
                    disabled={!canEditGroups}
                  />

                  {canEditMembers ? (
                    <div className="field-block">
                      <span className="muted">Members</span>
                      {viewers.length === 0 ? (
                        <p className="muted">No approved viewers yet.</p>
                      ) : (
                        viewers.map((v) => (
                          <label key={v.email} className="field-row">
                            <input
                              type="checkbox"
                              checked={editing.members.has(v.email)}
                              onChange={() => toggleInEditing('members', v.email)}
                            />
                            <span>{v.email}</span>
                          </label>
                        ))
                      )}
                    </div>
                  ) : (
                    <p className="muted">
                      Membership needs the &ldquo;view the approved viewer list&rdquo;
                      capability as well as group management — it names people. The
                      group&rsquo;s name and content scope are still yours to edit.
                    </p>
                  )}

                  {canEditGroups ? (
                  <>
                  <div className="field-block">
                    <span className="muted">Collections this group can see</span>
                    {collections.length === 0 ? (
                      <p className="muted">No collections.</p>
                    ) : (
                      collections.map((c) => (
                        <label key={c.guid} className="field-row">
                          <input
                            type="checkbox"
                            checked={editing.collectionIds.has(c.guid)}
                            onChange={() => toggleInEditing('collectionIds', c.guid)}
                          />
                          <span>
                            {c.name} <span className="muted">({c.videoCount})</span>
                          </span>
                        </label>
                      ))
                    )}
                  </div>

                  <div className="field-block">
                    <span className="muted">Individual videos this group can see</span>
                    {videos.length === 0 ? (
                      <p className="muted">No videos.</p>
                    ) : (
                      videos.map((v) => (
                        <label key={v.guid} className="field-row">
                          <input
                            type="checkbox"
                            checked={editing.videoIds.has(v.guid)}
                            onChange={() => toggleInEditing('videoIds', v.guid)}
                          />
                          <span>{v.title || 'Untitled'}</span>
                        </label>
                      ))
                    )}
                  </div>
                  </>
                  ) : (
                    <p className="muted">
                      What this group can see is set by staff without a group limit — your limit
                      is exactly what your groups can see.
                    </p>
                  )}

                  {gating.enabled &&
                  editing.collectionIds.size === 0 &&
                  editing.videoIds.size === 0 &&
                  editing.members.size > 0 ? (
                    <p className="error-text">
                      This group grants no content. With gating on, its members will see an empty
                      library.
                    </p>
                  ) : null}

                  <div className="field-row">
                    <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={saveEdit}>
                      Save
                    </button>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(null)}>
                      Cancel
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {canEditGroups ? (
      <div className="card card-pad">
        <h2 className="section-title">New group</h2>
        <form className="inline-form" onSubmit={create}>
          <input
            className="input"
            placeholder="Group name, e.g. Deck crew"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            aria-label="New group name"
          />
          <button type="submit" className="btn btn-primary" disabled={busy || !newName.trim()}>
            Create group
          </button>
        </form>
      </div>
      ) : null}
    </div>
  );
}

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import AppShell from '../components/AppShell';
import HomeExtras from '../components/features/HomeExtras';
import SearchMoment, { momentHref, useMoments } from '../components/features/SearchMoment';
import { PlayIcon, SearchIcon, ChevronLeftIcon, ChevronRightIcon } from '../components/icons';
import { auth0 } from '../lib/auth0';
import { normalizeEmail, trustedEmail } from '../lib/auth';
import { redis, k } from '../lib/redis';
import { viewerAccessFor } from '../lib/guard';
import { isGeoAllowed } from '../lib/geo';
import { withMonitorPage } from '../lib/monitor';
import { withSiteName } from '../lib/siteNameStore';
import { linkedQuery } from '../lib/searchLink';

async function gssp({ req, res }) {
  const session = await auth0.getSession(req, res);
  if (!session) {
    return { redirect: { destination: '/auth/login?returnTo=/', permanent: false } };
  }
  // Signed in but unverified: render a notice rather than redirecting to
  // login, which would bounce straight back here and loop.
  const email = trustedEmail(session.user);
  if (!email) {
    const claimed = normalizeEmail(session.user.email);
    return {
      props: {
        user: { email: claimed, name: session.user.name || claimed },
        isAdmin: false,
        approved: false,
        unverified: true,
      },
    };
  }
  const { approved, owner, staff } = await viewerAccessFor(email);
  // "admin" here means "show the Admin link" — an owner or anyone holding a
  // capability, since both have somewhere to go in /admin.
  const admin = owner || staff;
  const user = { email, name: session.user.name || email };
  if (!(await isGeoAllowed(req, { admin, email }))) {
    return { props: { user, isAdmin: admin, approved: false, geoBlocked: true } };
  }
  if (approved) {
    redis()
      .hset(k('viewer:lastseen'), { [email]: new Date().toISOString() })
      .catch(() => {});
  }
  return {
    props: {
      user,
      isAdmin: admin,
      approved,
    },
  };
}

export const getServerSideProps = withMonitorPage(withSiteName(gssp));

function fmtDuration(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
    : `${m}:${String(sec).padStart(2, '0')}`;
}

export default function Home({ user, isAdmin: admin, approved, geoBlocked, unverified, siteName }) {
  const [videos, setVideos] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  // Whether the search stopped early, and what it saw before the cap. See
  // pages/api/videos.js — both caps on that path are reported rather than
  // silently shortening the answer.
  const [cut, setCut] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [savedIds, setSavedIds] = useState([]);
  const [queryInput, setQueryInput] = useState('');
  const [query, setQuery] = useState('');
  // "Browse by book". Fetched only when the viewer first OPENS the list: the
  // index pages through the whole library at bunny, which an ordinary page
  // load should not pay for. 'idle' | 'loading' | 'error' | 'ready'.
  const [booksState, setBooksState] = useState('idle');
  const [books, setBooks] = useState([]);
  const [booksTruncated, setBooksTruncated] = useState(false);
  const loadBooks = (e) => {
    if (!e.currentTarget.open || booksState === 'loading' || booksState === 'ready') return;
    setBooksState('loading');
    fetch('/api/videos?index=books')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d) => {
        setBooks(d?.books || []);
        setBooksTruncated(Boolean(d?.truncated));
        setBooksState('ready');
      })
      // A failure says so and can be retried by closing and reopening; it is
      // never shown as "no passages", which would be a false statement.
      .catch(() => setBooksState('error'));
  };
  const moments = useMoments(query, videos.map((v) => v.guid));
  const router = useRouter();

  // A link can open the library already searched — the watch page's passage
  // links do. Read once the router has the URL, and applied to both states
  // so the results load without waiting out the typing debounce.
  const linked = router.isReady ? linkedQuery(router.query.q) : '';
  useEffect(() => {
    if (!linked) return;
    setQueryInput(linked);
    setQuery(linked);
  }, [linked]);
  const [collections, setCollections] = useState([]);
  const [activeCollection, setActiveCollection] = useState('');
  const [progress, setProgress] = useState([]);
  // Access-request form state. Declared with the other hooks (before any early
  // return) so the not-approved branch below can use it.
  const [requestNote, setRequestNote] = useState('');
  const [requestState, setRequestState] = useState('idle');
  const [requestError, setRequestError] = useState('');

  async function requestAccess(e) {
    e.preventDefault();
    setRequestState('sending');
    setRequestError('');
    try {
      const res = await fetch('/api/request-access', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ note: requestNote }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not send the request');
      setRequestState(data.duplicate ? 'duplicate' : 'sent');
    } catch (err) {
      setRequestError(err.message);
      setRequestState('idle');
    }
  }

  // Saved ids only — the page already holds the library it is allowed to see,
  // so intersecting locally means a saved video that has since left the
  // viewer's scope simply matches nothing rather than needing filtering here.
  useEffect(() => {
    let cancelled = false;
    fetch('/api/mylist')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled) setSavedIds(d?.ids || []);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // Debounced search.
  useEffect(() => {
    const t = setTimeout(() => {
      setQuery(queryInput.trim());
      setPage(1);
    }, 350);
    return () => clearTimeout(t);
  }, [queryInput]);

  const loadVideos = useCallback(async () => {
    if (!approved) return;
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({ page: String(page) });
      if (query) params.set('q', query);
      if (activeCollection) params.set('collection', activeCollection);
      const res = await fetch(`/api/videos?${params}`);
      if (!res.ok) throw new Error();
      const data = await res.json();
      setVideos(data.videos || []);
      setTotal(data.total || 0);
      setPages(data.pages || 1);
      setCut(
        data.truncated
          ? { shown: data.total || 0, matched: data.matched || 0, exact: data.matchedExact !== false }
          : null
      );
    } catch {
      setError('Could not load the library. Try again in a moment.');
    } finally {
      setLoading(false);
    }
  }, [approved, page, query, activeCollection]);

  useEffect(() => {
    loadVideos();
  }, [loadVideos]);

  useEffect(() => {
    if (!approved) return;
    fetch('/api/collections')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => setCollections(data?.collections || []))
      .catch(() => {});
    fetch('/api/progress')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => setProgress(data?.items || []))
      .catch(() => {});
  }, [approved]);

  if (unverified) {
    return (
      <AppShell siteName={siteName} user={user} isAdmin={false} approved={false}>
        <div className="card card-pad notice">
          <h1>Verify your email</h1>
          <p>
            You&apos;re signed in as <strong>{user.email}</strong>, but that address hasn&apos;t been
            verified yet. Check your inbox for the verification link, then reload this page.
          </p>
        </div>
      </AppShell>
    );
  }

  if (geoBlocked) {
    return (
      <AppShell siteName={siteName} user={user} isAdmin={admin} approved={false}>
        <div className="card card-pad notice">
          <h1>Not available in your region</h1>
          <p>
            You&apos;re signed in as <strong>{user.email}</strong>, but this portal isn&apos;t
            accessible from your current location.
          </p>
        </div>
      </AppShell>
    );
  }

  if (!approved) {
    return (
      <AppShell siteName={siteName} user={user} isAdmin={admin} approved={false}>
        <div className="card card-pad notice">
          <h1>Not approved yet</h1>
          <p>
            You&apos;re signed in as <strong>{user.email}</strong>, but this account isn&apos;t on
            the approved viewer list.
          </p>
          {requestState === 'sent' || requestState === 'duplicate' ? (
            <p>
              {requestState === 'duplicate'
                ? 'Your request is already waiting to be reviewed.'
                : 'Request sent — an administrator will review it.'}
            </p>
          ) : (
            <form className="stack-form" onSubmit={requestAccess}>
              <p>Ask for access and someone will review it.</p>
              <input
                className="input"
                placeholder="Optional: who you are, or why you need access"
                value={requestNote}
                onChange={(e) => setRequestNote(e.target.value)}
                maxLength={200}
                aria-label="Note for the administrator"
              />
              {requestError ? <p className="error-text">{requestError}</p> : null}
              <button
                type="submit"
                className="btn btn-primary"
                disabled={requestState === 'sending'}
              >
                {requestState === 'sending' ? 'Sending…' : 'Request access'}
              </button>
            </form>
          )}
        </div>
      </AppShell>
    );
  }

  const progressMap = Object.fromEntries(progress.map((p) => [p.videoId, p]));
  const continueWatching = progress.filter(
    (p) => p.seconds > 10 && p.duration > 0 && p.seconds < p.duration * 0.95
  );
  const hasThumbs = videos.some((v) => v.thumbnail);

  return (
    <AppShell siteName={siteName} user={user} isAdmin={admin} approved>
      {!query && !activeCollection && page === 1 ? <HomeExtras /> : null}
      {savedIds.length > 0 && !query && !activeCollection && page === 1 ? (
        <section className="cw-section">
          <h2 className="section-title">My list</h2>
          <div className="cw-strip">
            {/* Saved order, not library order, and no progress line: most
                saved videos have never been opened, and an empty track reads
                as "0% watched" rather than "not started". */}
            {savedIds
              .map((id) => videos.find((v) => v.guid === id))
              .filter(Boolean)
              .slice(0, 8)
              .map((v) => (
                <Link key={v.guid} href={`/watch/${v.guid}`} className="cw-card card">
                  <span className="cw-title">{v.title || 'Untitled'}</span>
                </Link>
              ))}
          </div>
        </section>
      ) : null}

      {continueWatching.length > 0 && !query && !activeCollection && page === 1 ? (
        <section className="cw-section">
          <h2 className="section-title">Continue watching</h2>
          <div className="cw-strip">
            {continueWatching.slice(0, 8).map((p) => (
              <Link key={p.videoId} href={`/watch/${p.videoId}`} className="cw-card card">
                <span className="cw-title">{p.title || 'Untitled'}</span>
                <span className="cw-meta">
                  {fmtDuration(p.seconds)} / {fmtDuration(p.duration)}
                </span>
                <span className="progress-line">
                  <span
                    style={{ width: `${Math.min(100, (p.seconds / p.duration) * 100)}%` }}
                  />
                </span>
              </Link>
            ))}
          </div>
        </section>
      ) : null}

      {/* Said plainly rather than shown as a shorter list: a viewer whose
          sermon was match 26 would otherwise see a search that confidently
          did not contain it. The count is only claimed when it is exact —
          when the note/transcript union was cut, the dropped matches were
          never fetched, so their number is genuinely unknown. */}
      {cut ? (
        <div className="notice">
          {cut.exact
            ? `Showing the first ${cut.shown} of ${cut.matched} matches — narrow the search to see the rest.`
            : `Showing the first ${cut.shown} matches, and there are more — narrow the search to see them.`}
        </div>
      ) : null}

      <div className="library-head">
        <h1>Library {total ? <span className="muted">({total})</span> : null}</h1>
        <div className="searchbar">
          <SearchIcon />
          <input
            className="input"
            type="search"
            placeholder="Search videos…"
            value={queryInput}
            onChange={(e) => setQueryInput(e.target.value)}
            aria-label="Search videos"
          />
        </div>
      </div>

      <details className="book-browse" onToggle={loadBooks}>
        <summary>Browse by book</summary>
        {booksState === 'ready' && books.length > 0 ? (
          <div className="chips">
            {books.map(({ book, count }) => (
              <button
                key={book}
                type="button"
                className={query === book ? 'chip active' : 'chip'}
                // The name alone is read as the whole book by the passage
                // search, which matches the same notes this was counted from.
                onClick={() => {
                  setQueryInput(book);
                  setQuery(book);
                  setPage(1);
                }}
              >
                {book} <span className="book-count">{count}</span>
              </button>
            ))}
          </div>
        ) : (
          <p className="muted book-empty">
            {booksState === 'loading'
              ? 'Loading…'
              : booksState === 'error'
                ? 'Could not load the book list — close and reopen to try again.'
                : booksState === 'ready'
                  ? 'No passages cited in notes yet.'
                  : null}
          </p>
        )}
        {booksTruncated ? (
          <p className="muted book-empty">Counted from the first 1,000 videos.</p>
        ) : null}
      </details>

      {collections.length > 0 ? (
        <div className="chips">
          <button
            type="button"
            className={activeCollection === '' ? 'chip active' : 'chip'}
            onClick={() => {
              setActiveCollection('');
              setPage(1);
            }}
          >
            All
          </button>
          {collections.map((c) => (
            <button
              key={c.guid}
              type="button"
              className={activeCollection === c.guid ? 'chip active' : 'chip'}
              onClick={() => {
                setActiveCollection(c.guid);
                setPage(1);
              }}
            >
              {c.name}
            </button>
          ))}
        </div>
      ) : null}

      {error ? <p className="error-text">{error}</p> : null}
      {loading ? <p className="muted">Loading…</p> : null}
      {!loading && !error && videos.length === 0 ? (
        <p className="empty">No videos {query ? 'match your search' : 'here yet'}.</p>
      ) : null}

      {hasThumbs ? (
        <div className="grid">
          {videos.map((v) => {
            const p = progressMap[v.guid];
            return (
              <Link key={v.guid} href={momentHref(v.guid, moments[v.guid])} className="vcard card">
                <span className="vthumb">
                  {v.thumbnail ? (
                    <img src={v.thumbnail} alt="" loading="lazy" />
                  ) : (
                    <span className="vthumb-fallback">
                      <PlayIcon width={28} height={28} />
                    </span>
                  )}
                  <span className="play-overlay">
                    <PlayIcon width={22} height={22} />
                  </span>
                  {v.length ? <span className="duration-badge">{fmtDuration(v.length)}</span> : null}
                  {p && p.duration ? (
                    <span className="progress-line thumb-progress">
                      <span style={{ width: `${Math.min(100, (p.seconds / p.duration) * 100)}%` }} />
                    </span>
                  ) : null}
                </span>
                <span className="vtitle">
                  {v.title}
                  <SearchMoment moment={moments[v.guid]} />
                </span>
              </Link>
            );
          })}
        </div>
      ) : (
        <div className="list-rows">
          {videos.map((v) => (
            <Link key={v.guid} href={momentHref(v.guid, moments[v.guid])} className="row card">
              <PlayIcon />
              <span className="row-title">
                {v.title}
                <SearchMoment moment={moments[v.guid]} />
              </span>
              {v.length ? <span className="muted">{fmtDuration(v.length)}</span> : null}
            </Link>
          ))}
        </div>
      )}

      {pages > 1 ? (
        <div className="pager">
          <button
            type="button"
            className="btn btn-ghost"
            disabled={page <= 1}
            onClick={() => setPage((p) => p - 1)}
          >
            <ChevronLeftIcon /> Previous
          </button>
          <span className="muted">
            Page {page} of {pages}
          </span>
          <button
            type="button"
            className="btn btn-ghost"
            disabled={page >= pages}
            onClick={() => setPage((p) => p + 1)}
          >
            Next <ChevronRightIcon />
          </button>
        </div>
      ) : null}
    </AppShell>
  );
}

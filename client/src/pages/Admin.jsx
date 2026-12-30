import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { admin } from '../lib/api';

const TABS = ['Overview', 'Titles', 'Sync', 'Taxonomy'];
const fmtBytes = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`);
const when = (d) => (d ? new Date(d).toLocaleString() : '—');

function useLoad(fn, deps) {
  const [state, setState] = useState({ data: null, error: '', loading: true });
  const run = useCallback(async () => {
    setState((s) => ({ ...s, loading: true, error: '' }));
    try {
      setState({ data: await fn(), error: '', loading: false });
    } catch (e) {
      setState({ data: null, error: e.message, loading: false });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => {
    run();
  }, [run]);
  return { ...state, reload: run };
}

const Err = ({ children }) => (children ? <p className="form-error" role="alert">{children}</p> : null);

function Overview() {
  const { data, error, loading } = useLoad(() => admin.get('/status'), []);
  if (loading) return <p>Loading…</p>;
  if (error) return <Err>{error}</Err>;
  const t = data.titles;
  const stat = (label, value) => (
    <div className="admin-stat" key={label}>
      <strong>{value}</strong>
      <span>{label}</span>
    </div>
  );
  return (
    <>
      <div className="admin-stats">
        {stat('Database', data.database)}
        {stat('Published', t.published ?? 0)}
        {stat('Drafts', t.draft ?? 0)}
        {stat('Unpublished', t.unpublished ?? 0)}
        {stat('Users', data.users)}
        {stat('Playback errors (24h)', data.playbackErrorsLast24h)}
        {stat('Sync failures (7d)', data.syncFailuresLast7d)}
        {stat('Uptime', `${Math.round(data.uptimeSeconds / 60)} min`)}
      </div>
      <p className="field__note">
        Last sync: {data.lastSync ? `${data.lastSync.status} at ${when(data.lastSync.started_at)}` : 'never'} · TMDB {data.tmdbConfigured ? 'configured' : 'not configured'}
      </p>
      <p className="field__note">
        Video storage: {data.videoAssets.map((a) => `${a.n} ${a.status} (${fmtBytes(Number(a.bytes))})`).join(', ') || 'no files'}
        {data.storage.freeBytes != null && ` · disk free ${fmtBytes(data.storage.freeBytes)}`}. {data.storage.persistentWarning}
      </p>
    </>
  );
}

function TitleForm({ id, taxonomy, onDone }) {
  const blank = { title: '', type: 'movie', language: 'Tamil', genres: [], year: new Date().getFullYear(), runtimeMinutes: '', description: '', rating: 0, director: '', poster: '', backdrop: '' };
  const [form, setForm] = useState(blank);
  const [assets, setAssets] = useState([]);
  const [meta, setMeta] = useState(null);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const [progress, setProgress] = useState(null);
  const [license, setLicense] = useState('');
  const [hls, setHls] = useState('');

  const load = useCallback(async () => {
    if (!id) return;
    const { title, assets: a } = await admin.get(`/titles/${encodeURIComponent(id)}`);
    setMeta(title);
    setAssets(a);
    setForm({
      title: title.title, type: title.type, language: title.language, genres: title.genres, year: title.year, runtimeMinutes: title.runtime_minutes ?? '',
      description: title.description, rating: Number(title.rating), director: title.extra?.director ?? '', poster: title.poster ?? '', backdrop: title.backdrop ?? '',
    });
  }, [id]);
  useEffect(() => {
    load().catch((e) => setError(e.message));
  }, [load]);

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const body = () => ({
    ...form,
    year: Number(form.year),
    rating: Number(form.rating),
    runtimeMinutes: form.runtimeMinutes ? Number(form.runtimeMinutes) : undefined,
    director: form.director || undefined,
    poster: form.poster || undefined,
    backdrop: form.backdrop || undefined,
  });
  const guard = async (fn, ok) => {
    setError('');
    setMsg('');
    try {
      await fn();
      setMsg(ok);
    } catch (e) {
      setError(e.message);
    }
  };
  const save = (e) => {
    e.preventDefault();
    guard(async () => {
      const r = id ? await admin.send('PATCH', `/titles/${encodeURIComponent(id)}`, body()) : await admin.send('POST', '/titles', body());
      if (!id) onDone(r.title.id);
      else await load();
    }, 'Saved.');
  };
  const upload = (path, file, extra = {}) =>
    guard(async () => {
      const f = new FormData();
      Object.entries(extra).forEach(([k, v]) => f.set(k, v));
      f.set('file', file);
      setProgress(0);
      try {
        await admin.upload(path, f, setProgress);
      } finally {
        setProgress(null);
      }
      await load();
    }, 'Uploaded.');

  const toggleGenre = (g) => setForm((f) => ({ ...f, genres: f.genres.includes(g) ? f.genres.filter((x) => x !== g) : [...f.genres, g] }));

  return (
    <div className="admin-panel">
      <div className="admin-row">
        <h2>{id ? `Edit: ${meta?.title ?? id}` : 'New title'}</h2>
        <button className="btn btn-quiet" type="button" onClick={() => onDone(null)}>
          Back to list
        </button>
      </div>
      <form className="auth-card contact-form" onSubmit={save}>
        <div className="field field--full">
          <label htmlFor="t-title">Title</label>
          <input id="t-title" value={form.title} onChange={set('title')} required maxLength={200} />
        </div>
        <div className="field">
          <label htmlFor="t-type">Type</label>
          <select id="t-type" value={form.type} onChange={set('type')}>
            <option value="movie">Movie</option>
            <option value="series">Series</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="t-lang">Language</label>
          <select id="t-lang" value={form.language} onChange={set('language')}>
            {taxonomy.language.map((l) => (
              <option key={l}>{l}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="t-year">Release year</label>
          <input id="t-year" type="number" min="1888" max="2100" value={form.year} onChange={set('year')} required />
        </div>
        <div className="field">
          <label htmlFor="t-run">Runtime (minutes)</label>
          <input id="t-run" type="number" min="1" max="1000" value={form.runtimeMinutes} onChange={set('runtimeMinutes')} />
        </div>
        <div className="field">
          <label htmlFor="t-rating">Rating (0–10)</label>
          <input id="t-rating" type="number" min="0" max="10" step="0.1" value={form.rating} onChange={set('rating')} />
        </div>
        <div className="field">
          <label htmlFor="t-dir">Director</label>
          <input id="t-dir" value={form.director} onChange={set('director')} maxLength={100} />
        </div>
        <div className="field field--full">
          <label>Genres</label>
          <div className="filters-scroll">
            {taxonomy.genre.map((g) => (
              <button key={g} type="button" className={`chip ${form.genres.includes(g) ? 'is-active' : ''}`} aria-pressed={form.genres.includes(g)} onClick={() => toggleGenre(g)}>
                {g}
              </button>
            ))}
          </div>
        </div>
        <div className="field field--full">
          <label htmlFor="t-desc">Description</label>
          <textarea id="t-desc" rows={4} value={form.description} onChange={set('description')} maxLength={4000} />
        </div>
        <div className="field">
          <label htmlFor="t-poster">Poster URL</label>
          <input id="t-poster" value={form.poster} onChange={set('poster')} />
        </div>
        <div className="field">
          <label htmlFor="t-back">Backdrop URL</label>
          <input id="t-back" value={form.backdrop} onChange={set('backdrop')} />
        </div>
        <Err>{error}</Err>
        {msg && <p className="field__note" role="status">{msg}</p>}
        <button className="btn btn-primary" type="submit">
          {id ? 'Save changes' : 'Create draft'}
        </button>
      </form>

      {id && meta && (
        <>
          <h3>Artwork</h3>
          <div className="admin-row">
            {['poster', 'backdrop'].map((slot) => (
              <label key={slot} className="btn btn-ghost btn-sm">
                Upload {slot}
                <input type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => e.target.files[0] && upload(`/titles/${encodeURIComponent(id)}/image/${slot}`, e.target.files[0])} />
              </label>
            ))}
          </div>

          <h3>Video &amp; subtitles</h3>
          <p className="field__note">Only upload content you own or are licensed to stream. A licence / authorisation note is required for every file. MP4 (H.264/AAC) or WebM; subtitles as WebVTT.</p>
          <div className="field">
            <label htmlFor="lic">Licence / authorisation note</label>
            <input id="lic" value={license} onChange={(e) => setLicense(e.target.value)} placeholder="e.g. Own production, release signed 2026-01-05" maxLength={500} />
          </div>
          <div className="admin-row">
            <label className="btn btn-ghost btn-sm">
              Upload video file
              <input type="file" accept="video/mp4,video/webm" hidden onChange={(e) => e.target.files[0] && upload(`/titles/${encodeURIComponent(id)}/video`, e.target.files[0], { licenseNote: license, label: 'Original' })} />
            </label>
            <label className="btn btn-ghost btn-sm">
              Upload subtitles (.vtt)
              <input type="file" accept=".vtt,text/vtt" hidden onChange={(e) => e.target.files[0] && upload(`/titles/${encodeURIComponent(id)}/video`, e.target.files[0], { licenseNote: license, kind: 'subtitle', label: 'English' })} />
            </label>
          </div>
          {progress !== null && (
            <div className="admin-progress" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}>
              <span style={{ width: `${progress}%` }} />
              <em>{progress}%</em>
            </div>
          )}
          <div className="admin-row">
            <input aria-label="HLS playlist URL" className="admin-grow" value={hls} onChange={(e) => setHls(e.target.value)} placeholder="https://your-cdn.example/movie/master.m3u8" />
            <button className="btn btn-ghost btn-sm" type="button" onClick={() => guard(async () => (await admin.send('POST', `/titles/${encodeURIComponent(id)}/hls`, { url: hls, licenseNote: license }), setHls(''), load()), 'HLS stream attached.')}>
              Attach HLS stream
            </button>
          </div>
          <table className="admin-table">
            <thead>
              <tr><th>Kind</th><th>Label</th><th>Status</th><th>Size</th><th>Licence</th><th /></tr>
            </thead>
            <tbody>
              {assets.map((a) => (
                <tr key={a.id}>
                  <td>{a.kind}</td><td>{a.label}</td><td>{a.status}</td><td>{a.size_bytes ? fmtBytes(Number(a.size_bytes)) : '—'}</td><td>{a.license_note}</td>
                  <td>{a.status === 'validated' && <button className="link-btn link-btn--danger" type="button" onClick={() => guard(async () => (await admin.send('POST', `/assets/${a.id}/disable`), load()), 'Asset disabled.')}>Disable</button>}</td>
                </tr>
              ))}
              {assets.length === 0 && <tr><td colSpan={6}>No video yet. Without a validated video the title shows as not available for playback.</td></tr>}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}

function Titles({ taxonomy }) {
  const [editing, setEditing] = useState(undefined); // undefined = list, null = new, string = id
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [error, setError] = useState('');
  const { data, loading, error: loadError, reload } = useLoad(() => admin.get(`/titles?status=${status}&q=${encodeURIComponent(q)}`), [status, q]);

  if (editing !== undefined)
    return (
      <TitleForm
        id={editing}
        taxonomy={taxonomy}
        onDone={(newId) => {
          if (newId) setEditing(newId);
          else (setEditing(undefined), reload());
        }}
      />
    );
  const act = async (id, newStatus) => {
    setError('');
    try {
      await (newStatus === 'archived' ? admin.send('DELETE', `/titles/${encodeURIComponent(id)}`) : admin.send('POST', `/titles/${encodeURIComponent(id)}/status`, { status: newStatus }));
      reload();
    } catch (e) {
      setError(e.message);
    }
  };
  return (
    <div className="admin-panel">
      <div className="admin-row">
        <input aria-label="Search titles" className="admin-grow" placeholder="Search titles…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All statuses</option>
          {['draft', 'published', 'unpublished', 'archived'].map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        <button className="btn btn-primary btn-sm" type="button" onClick={() => setEditing(null)}>
          Add title
        </button>
      </div>
      <Err>{error || loadError}</Err>
      {loading && !data ? (
        <p>Loading…</p>
      ) : (
        <div className="admin-scroll">
          <table className="admin-table">
            <thead>
              <tr><th>Title</th><th>Type</th><th>Lang</th><th>Year</th><th>Source</th><th>Videos</th><th>Status</th><th>Actions</th></tr>
            </thead>
            <tbody>
              {data?.items.map((t) => (
                <tr key={t.id}>
                  <td>{t.title}</td><td>{t.type}</td><td>{t.language}</td><td>{t.year}</td><td>{t.source}</td><td>{t.videos}</td><td>{t.status}</td>
                  <td className="admin-actions">
                    <button className="link-btn" type="button" onClick={() => setEditing(t.id)}>Edit</button>
                    {t.status !== 'published' && t.status !== 'archived' && <button className="link-btn" type="button" onClick={() => act(t.id, 'published')}>Publish</button>}
                    {t.status === 'published' && <button className="link-btn" type="button" onClick={() => act(t.id, 'unpublished')}>Unpublish</button>}
                    {t.status !== 'archived' && <button className="link-btn link-btn--danger" type="button" onClick={() => window.confirm(`Archive "${t.title}"? It will be hidden from the site but kept in the database.`) && act(t.id, 'archived')}>Archive</button>}
                    {t.status === 'archived' && <button className="link-btn" type="button" onClick={() => act(t.id, 'draft')}>Restore</button>}
                  </td>
                </tr>
              ))}
              {data?.items.length === 0 && <tr><td colSpan={8}>No titles match.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function Sync() {
  const logs = useLoad(() => admin.get('/sync/logs'), []);
  const fails = useLoad(() => admin.get('/sync/failures'), []);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    setMsg('');
    try {
      const r = await admin.send('POST', '/sync/run');
      setMsg(`Sync ${r.status}${r.message ? `: ${r.message}` : ` — ${r.created ?? 0} new, ${r.updated ?? 0} updated, ${r.duplicates ?? 0} duplicates, ${r.published ?? 0} published, ${r.failed ?? 0} failed`}`);
      logs.reload();
      fails.reload();
    } catch (e) {
      setMsg(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="admin-panel">
      <p className="field__note">Runs automatically every 24 hours. New titles are imported as drafts (metadata only) and published automatically only after an authorised video is attached.</p>
      <div className="admin-row">
        <button className="btn btn-primary btn-sm" type="button" onClick={run} disabled={busy}>{busy ? 'Running…' : 'Run sync now'}</button>
        {msg && <span role="status">{msg}</span>}
      </div>
      <h3>Update history</h3>
      <div className="admin-scroll">
        <table className="admin-table">
          <thead><tr><th>Started</th><th>Trigger</th><th>Status</th><th>New</th><th>Updated</th><th>Dupes</th><th>Published</th><th>Failed</th></tr></thead>
          <tbody>
            {logs.data?.items.map((l) => (
              <tr key={l.id}><td>{when(l.started_at)}</td><td>{l.trigger}</td><td>{l.status}</td><td>{l.created}</td><td>{l.updated}</td><td>{l.duplicates}</td><td>{l.published}</td><td>{l.failed}</td></tr>
            ))}
            {logs.data?.items.length === 0 && <tr><td colSpan={8}>No sync has run yet.</td></tr>}
          </tbody>
        </table>
      </div>
      <h3>Import failures</h3>
      <div className="admin-scroll">
        <table className="admin-table">
          <thead><tr><th>When</th><th>Item</th><th>Message</th></tr></thead>
          <tbody>
            {fails.data?.items.map((f) => (
              <tr key={f.id}><td>{when(f.created_at)}</td><td>{f.external_id}</td><td>{f.message}</td></tr>
            ))}
            {fails.data?.items.length === 0 && <tr><td colSpan={3}>No failures.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Taxonomy({ taxonomy, reload }) {
  const [kind, setKind] = useState('language');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const act = async (fn) => {
    setError('');
    try {
      await fn();
      reload();
    } catch (e) {
      setError(e.message);
    }
  };
  return (
    <div className="admin-panel">
      <div className="admin-row">
        <select aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="language">Language</option>
          <option value="genre">Genre</option>
          <option value="category">Category</option>
        </select>
        <input aria-label="Name" className="admin-grow" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="New name" />
        <button className="btn btn-primary btn-sm" type="button" disabled={!name.trim()} onClick={() => act(async () => (await admin.send('POST', '/taxonomy', { kind, name }), setName('')))}>Add</button>
      </div>
      <Err>{error}</Err>
      {['language', 'genre', 'category'].map((k) => (
        <div key={k}>
          <h3>{k[0].toUpperCase() + k.slice(1)}s</h3>
          <div className="filters-scroll">
            {taxonomy[k].map((n) => (
              <span key={n} className="chip">
                {n}{' '}
                <button type="button" className="admin-x" aria-label={`Remove ${n}`} onClick={() => act(() => admin.send('DELETE', `/taxonomy/${k}/${encodeURIComponent(n)}`))}>×</button>
              </span>
            ))}
            {taxonomy[k].length === 0 && <span className="field__note">None yet.</span>}
          </div>
        </div>
      ))}
    </div>
  );
}

export default function Admin() {
  const { user, ready, isAdmin } = useAuth();
  const [tab, setTab] = useState('Overview');
  const tax = useLoad(() => (isAdmin ? admin.get('/taxonomy') : Promise.resolve(null)), [isAdmin]);

  if (!ready) return <div className="page page--catalog" aria-busy="true" />;
  if (!isAdmin)
    return (
      <div className="page page--catalog">
        <div className="empty-state">
          <h2>{user ? 'Administrators only' : 'Sign in required'}</h2>
          <p>{user ? 'Your account does not have access to the admin dashboard.' : 'Sign in with an administrator account to continue.'}</p>
          <Link className="btn btn-primary" to={user ? '/' : '/account'}>{user ? 'Back to home' : 'Sign in'}</Link>
        </div>
      </div>
    );
  return (
    <div className="page page--catalog">
      <header className="page-head">
        <p className="eyebrow">Admin</p>
        <h1>Dashboard</h1>
      </header>
      <div className="filters-scroll" role="tablist">
        {TABS.map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} type="button" className={`chip ${tab === t ? 'is-active' : ''}`} onClick={() => setTab(t)}>{t}</button>
        ))}
      </div>
      {tax.error && <Err>{tax.error}</Err>}
      {tab === 'Overview' && <Overview />}
      {tab === 'Titles' && tax.data && <Titles taxonomy={tax.data} />}
      {tab === 'Sync' && <Sync />}
      {tab === 'Taxonomy' && tax.data && <Taxonomy taxonomy={tax.data} reload={tax.reload} />}
    </div>
  );
}

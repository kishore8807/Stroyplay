// Integration tests. Need a disposable Postgres: TEST_DATABASE_URL=postgres://... npm test
// WARNING: the public schema of TEST_DATABASE_URL is dropped and recreated. Never point this at real data.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { createPool, migrate } from '../src/db.js';
import { createDbProvider } from '../src/providers/db.js';
import { bootstrapAdmin } from '../src/routes/auth.js';
import { runSync, fetchJson } from '../src/sync.js';

const URL_ = process.env.TEST_DATABASE_URL;
const skip = !URL_ && 'TEST_DATABASE_URL not set';
let db, server, base, adminTok, userTok, otherTok;
const media = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-media-'));

const api = async (method, p, { token, body, form } = {}) => {
  const res = await fetch(base + p, {
    method,
    headers: { ...(token && { Authorization: `Bearer ${token}` }), ...(body && { 'Content-Type': 'application/json' }) },
    body: form ?? (body && JSON.stringify(body)),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not json */
  }
  return { status: res.status, body: json, text, headers: res.headers };
};
const mp4 = (extra = 'a') => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(8), Buffer.from(extra.repeat(2000))]);
const upload = (buf, fields = {}) => {
  const f = new FormData();
  f.set('file', new Blob([buf]), 'movie.mp4');
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

before(async () => {
  if (skip) return;
  process.env.MEDIA_DIR = media;
  process.env.AUTH_RATE_LIMIT_MAX = '1000';
  db = createPool({ DATABASE_URL: URL_ });
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(db);
  await bootstrapAdmin(db, { ADMIN_EMAIL: 'admin@test.local', ADMIN_PASSWORD: 'correct-horse-battery' });
  const app = createApp(createDbProvider(db, { ttlMs: 1 }), { db, jwtSecret: 'x'.repeat(40), staticDir: '/nonexistent', rateLimitMax: 10000 });
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  server?.close();
  await db?.end();
});

test('auth: register, login, wrong password, no role escalation', { skip }, async () => {
  const reg = await api('POST', '/api/auth/register', { body: { email: 'User@Test.local', password: 'password123', displayName: 'U', role: 'admin' } });
  assert.equal(reg.status, 201);
  assert.equal(reg.body.user.role, 'user');
  userTok = reg.body.token;
  assert.equal((await api('POST', '/api/auth/register', { body: { email: 'user@test.local', password: 'password123' } })).status, 409);
  assert.equal((await api('POST', '/api/auth/register', { body: { email: 'bad', password: 'short' } })).status, 400);
  assert.equal((await api('POST', '/api/auth/login', { body: { email: 'user@test.local', password: 'nope-nope-nope' } })).status, 401);
  const admin = await api('POST', '/api/auth/login', { body: { email: 'admin@test.local', password: 'correct-horse-battery' } });
  assert.equal(admin.body.user.role, 'admin');
  adminTok = admin.body.token;
  otherTok = (await api('POST', '/api/auth/register', { body: { email: 'other@test.local', password: 'password123' } })).body.token;
  const hash = (await db.query(`SELECT password_hash FROM users WHERE email='user@test.local'`)).rows[0].password_hash;
  assert.match(hash, /^\$2[aby]\$/);
  assert.equal((await api('GET', '/api/auth/me', { token: userTok })).body.user.email, 'user@test.local');
  assert.equal((await api('GET', '/api/auth/me', { token: 'garbage' })).status, 401);
});

test('admin authorization: anonymous 401, normal user 403, admin ok', { skip }, async () => {
  for (const [m, p] of [['GET', '/api/admin/status'], ['GET', '/api/admin/titles'], ['POST', '/api/admin/titles'], ['POST', '/api/admin/sync/run'], ['POST', '/api/admin/titles/x/video']]) {
    assert.equal((await api(m, p)).status, 401, `${m} ${p} anonymous`);
    assert.equal((await api(m, p, { token: userTok, body: m === 'POST' ? {} : undefined })).status, 403, `${m} ${p} user`);
  }
  const st = await api('GET', '/api/admin/status', { token: adminTok });
  assert.equal(st.status, 200);
  assert.equal(st.body.database, 'ok');
});

let titleId;
test('movie management: create, validate, duplicate, edit, publish gating', { skip }, async () => {
  const body = { title: 'Test Film', type: 'movie', language: 'Tamil', genres: ['Drama'], year: 2025, runtimeMinutes: 125, description: 'A test.', rating: 7.5, director: 'D' };
  assert.equal((await api('POST', '/api/admin/titles', { token: adminTok, body: { ...body, language: 'Klingon' } })).status, 400);
  assert.equal((await api('POST', '/api/admin/titles', { token: adminTok, body: { ...body, genres: ['Nope'] } })).status, 400);
  assert.equal((await api('POST', '/api/admin/titles', { token: adminTok, body: { title: '' } })).status, 400);
  const c = await api('POST', '/api/admin/titles', { token: adminTok, body });
  assert.equal(c.status, 201);
  titleId = c.body.title.id;
  assert.equal(c.body.title.status, 'draft');
  assert.equal((await api('POST', '/api/admin/titles', { token: adminTok, body: { ...body, title: 'TEST film' } })).status, 409);
  assert.equal((await api('GET', `/api/title/${titleId}`)).status, 404, 'draft is not public');
  assert.equal((await api('POST', `/api/admin/titles/${titleId}/status`, { token: adminTok, body: { status: 'published' } })).status, 422);
  const e = await api('PATCH', `/api/admin/titles/${titleId}`, { token: adminTok, body: { poster: '/images/movies/posters/fallback-poster.webp', description: 'Edited.' } });
  assert.equal(e.body.title.locked, true);
  assert.equal((await api('POST', `/api/admin/titles/${titleId}/status`, { token: adminTok, body: { status: 'published' } })).status, 200);
  const pub = await api('GET', `/api/title/${titleId}`);
  assert.equal(pub.status, 200);
  assert.equal(pub.body.title.playable, false, 'metadata without authorised video is not playable');
  assert.equal(pub.body.title.director, 'D');
  assert.equal((await api('GET', '/api/search?q=test%20film&year=2025')).body.items.length, 1);
});

let assetId;
test('upload: validation, integrity, duplicate detection, signed streaming with Range', { skip }, async () => {
  const lic = { licenseNote: 'Own production, signed release' };
  assert.equal((await api('POST', `/api/admin/titles/${titleId}/video`, { token: adminTok, form: upload(mp4(), {}) })).status, 400);
  assert.equal((await api('POST', `/api/admin/titles/${titleId}/video`, { token: adminTok, form: upload(Buffer.from('MZ not a video'), lic) })).status, 415);
  const ok = await api('POST', `/api/admin/titles/${titleId}/video`, { token: adminTok, form: upload(mp4(), { ...lic, label: '1080p' }) });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.verified, true);
  assert.equal(ok.body.asset.status, 'validated');
  assetId = ok.body.asset.id;
  assert.equal((await api('POST', `/api/admin/titles/${titleId}/video`, { token: adminTok, form: upload(mp4(), lic) })).status, 409);
  assert.equal(fs.readdirSync(path.join(media, 'tmp')).length, 0, 'temp files cleaned');

  const pb = await api('GET', `/api/title/${titleId}/playback`);
  assert.equal(pb.body.available, true);
  const src = pb.body.sources[0].src;
  assert.ok(!JSON.stringify(pb.body).includes(media), 'no storage path leaked');
  assert.equal((await api('GET', `/api/stream/${assetId}`)).status, 403);
  assert.equal((await api('GET', `/api/stream/${assetId}?t=bad`)).status, 403);
  const full = await fetch(base + src);
  assert.equal(full.status, 200);
  assert.equal(full.headers.get('content-type'), 'video/mp4');
  await full.arrayBuffer();
  const part = await fetch(base + src, { headers: { Range: 'bytes=0-9' } });
  assert.equal(part.status, 206);
  assert.equal((await part.arrayBuffer()).byteLength, 10);
  assert.equal((await api('GET', `/api/title/${titleId}`)).body.title.playable, true);
  const f = new FormData();
  f.set('file', new Blob(['WEBVTT\n\n00:00.000 --> 00:01.000\nHi']), 'a.vtt');
  f.set('licenseNote', 'Own subtitles');
  f.set('kind', 'subtitle');
  f.set('label', 'English');
  assert.equal((await api('POST', `/api/admin/titles/${titleId}/video`, { token: adminTok, form: f })).status, 201);
  assert.equal((await api('GET', `/api/title/${titleId}/playback`)).body.subtitles.length, 1);
});

test('upload: oversized file rejected', { skip }, async () => {
  process.env.MAX_UPLOAD_MB = '0.001';
  const small = createApp(createDbProvider(db), { db, jwtSecret: 'x'.repeat(40), staticDir: '/nonexistent', rateLimitMax: 1000 }).listen(0);
  try {
    const res = await fetch(`http://127.0.0.1:${small.address().port}/api/admin/titles/${titleId}/video`, { method: 'POST', headers: { Authorization: `Bearer ${adminTok}` }, body: upload(mp4('z'), { licenseNote: 'Own production' }) });
    assert.equal(res.status, 413);
  } finally {
    small.close();
    delete process.env.MAX_UPLOAD_MB;
  }
});

test('user data: watchlist, history, continue watching, isolation, recommendations', { skip }, async () => {
  assert.equal((await api('GET', '/api/me/watchlist')).status, 401);
  assert.equal((await api('PUT', `/api/me/watchlist/${titleId}`, { token: userTok })).status, 200);
  assert.equal((await api('PUT', '/api/me/watchlist/nope', { token: userTok })).status, 404);
  assert.equal((await api('GET', '/api/me/watchlist', { token: userTok })).body.items.length, 1);
  assert.equal((await api('GET', '/api/me/watchlist', { token: otherTok })).body.items.length, 0, 'other user sees nothing');
  assert.equal((await api('PUT', `/api/me/history/${titleId}`, { token: userTok, body: { position: 300, duration: 7500 } })).status, 200);
  assert.equal((await api('PUT', `/api/me/history/${titleId}`, { token: userTok, body: { position: -1, duration: 1 } })).status, 400);
  const h = await api('GET', '/api/me/history', { token: userTok });
  assert.equal(h.body.continueWatching[0].position, 300);
  assert.equal((await api('GET', '/api/me/history', { token: otherTok })).body.items.length, 0);
  assert.equal((await api('PATCH', '/api/auth/me', { token: userTok, body: { languagePref: 'Tamil', genrePrefs: ['Drama'] } })).body.user.languagePref, 'Tamil');
  assert.equal((await api('GET', '/api/me/recommendations', { token: userTok })).status, 200);
  assert.equal((await api('DELETE', `/api/me/watchlist/${titleId}`, { token: userTok })).status, 200);
});

test('catalogue: taxonomy protection, playback error log, archive keeps the row', { skip }, async () => {
  assert.equal((await api('DELETE', '/api/admin/taxonomy/genre/Drama', { token: adminTok })).status, 409);
  assert.equal((await api('POST', '/api/admin/taxonomy', { token: adminTok, body: { kind: 'language', name: 'Kannada' } })).status, 201);
  assert.equal((await api('POST', '/api/playback-error', { body: { titleId, message: 'stalled' } })).status, 202);
  assert.equal((await api('GET', '/api/admin/status', { token: adminTok })).body.playbackErrorsLast24h, 1);
  assert.equal((await api('DELETE', `/api/admin/titles/${titleId}`, { token: adminTok })).status, 200);
  assert.equal((await api('GET', `/api/title/${titleId}`)).status, 404);
  assert.equal((await db.query('SELECT status FROM titles WHERE id=$1', [titleId])).rows[0].status, 'archived');
});

test('health reports database outage with 503', { skip }, async () => {
  const dead = createPool({ DATABASE_URL: 'postgres://x:y@127.0.0.1:1/none' });
  const app = createApp(createDbProvider(dead), { db: dead, jwtSecret: 'x'.repeat(40), staticDir: '/nonexistent' }).listen(0);
  try {
    const r = await fetch(`http://127.0.0.1:${app.address().port}/api/health`);
    assert.equal(r.status, 503);
    assert.equal((await r.json()).database, 'unreachable');
  } finally {
    app.close();
    await dead.end().catch(() => {});
  }
});

// ----- automatic sync (TMDB mocked) -----
const tmdbRes = (results) => ({ ok: true, status: 200, json: async () => ({ results, total_pages: 1 }) });
const raw = (id, title, extra = {}) => ({ id, title, overview: 'Plot', poster_path: '/p.jpg', backdrop_path: '/b.jpg', release_date: '2026-12-01', original_language: 'ta', genre_ids: [18], vote_average: 7, popularity: 10, ...extra });
const env = { TMDB_READ_TOKEN: 'token' };
const onlyTamil = (results) => async (u) => (!String(u).includes('/discover/') ? { ok: false, status: 404 } : String(u).includes('with_original_language=ta') ? tmdbRes(results) : tmdbRes([]));

test('sync: imports drafts, detects duplicates, updates, respects admin edits, auto-publishes only with video', { skip }, async () => {
  await db.query(`INSERT INTO titles (id,type,title,language,genres,year,description,poster,source,status) VALUES ('manual-dup','movie','Existing Film','Tamil','{Drama}',2026,'x','/p','manual','published')`);
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes('/discover/movie') && u.includes('with_original_language=ta')) return tmdbRes([raw(1, 'Brand New'), raw(2, 'Existing Film')]);
    if (u.includes('/discover/movie')) return tmdbRes([]);
    return { ok: true, status: 200, json: async () => raw(1, 'Brand New') };
  };
  const r1 = await runSync({ db, env, fetchImpl, force: true, trigger: 'test', baseDelayMs: 1 });
  assert.equal(r1.status, 'success');
  assert.equal(r1.created, 1);
  assert.equal(r1.duplicates, 1);
  assert.equal(r1.published, 0, 'no video -> stays unpublished');
  assert.equal((await db.query(`SELECT status FROM titles WHERE id='tmdb-1'`)).rows[0].status, 'draft');
  assert.equal((await api('GET', '/api/title/tmdb-1')).status, 404);

  const r2 = await runSync({ db, env, fetchImpl: onlyTamil([raw(1, 'Brand New', { vote_average: 9 })]), force: true, baseDelayMs: 1 });
  assert.equal(r2.created, 0);
  assert.ok(r2.updated >= 1);
  assert.equal(Number((await db.query(`SELECT rating FROM titles WHERE id='tmdb-1'`)).rows[0].rating), 9);

  assert.equal((await runSync({ db, env, fetchImpl, baseDelayMs: 1 })).status, 'skipped', '24h guard');

  await db.query(`UPDATE titles SET locked = true, title = 'Admin Title' WHERE id = 'tmdb-1'`);
  await runSync({ db, env, fetchImpl: onlyTamil([raw(1, 'Overwritten')]), force: true, baseDelayMs: 1 });
  assert.equal((await db.query(`SELECT title FROM titles WHERE id='tmdb-1'`)).rows[0].title, 'Admin Title');

  await db.query(`INSERT INTO video_assets (title_id,kind,external_url,status,license_note) VALUES ('tmdb-1','hls','https://cdn.example/x.m3u8','validated','licensed')`);
  const r3 = await runSync({ db, env, fetchImpl: onlyTamil([]), force: true, baseDelayMs: 1 });
  assert.equal(r3.published, 1);
  assert.equal((await db.query(`SELECT status FROM titles WHERE id='tmdb-1'`)).rows[0].status, 'published');
  assert.ok((await api('GET', '/api/admin/sync/logs', { token: adminTok })).body.items.length >= 3);
});

test('sync: retries temporary failures, logs permanent failures, skips without credentials, no concurrent runs', { skip }, async () => {
  let n = 0;
  const flaky = async () => (++n < 3 ? { ok: false, status: 503 } : { ok: true, status: 200, json: async () => ({ ok: 1 }) });
  assert.deepEqual(await fetchJson('https://x', { fetchImpl: flaky, baseDelayMs: 1 }), { ok: 1 });
  assert.equal(n, 3);
  let m = 0;
  await assert.rejects(fetchJson('https://x', { fetchImpl: async () => (m++, { ok: false, status: 401 }), baseDelayMs: 1 }));
  assert.equal(m, 1, '4xx not retried');

  const r = await runSync({ db, env, fetchImpl: async () => ({ ok: false, status: 500 }), force: true, baseDelayMs: 1 });
  assert.ok(['failed', 'partial'].includes(r.status));
  assert.ok((await api('GET', '/api/admin/sync/failures', { token: adminTok })).body.items.length > 0);
  assert.equal((await runSync({ db, env: {}, force: true })).status, 'skipped');

  const slow = async () => {
    await new Promise((res) => setTimeout(res, 150));
    return tmdbRes([]);
  };
  const [a, b] = await Promise.all([runSync({ db, env, fetchImpl: slow, force: true, baseDelayMs: 1 }), runSync({ db, env, fetchImpl: slow, force: true, baseDelayMs: 1 })]);
  assert.equal([a.status, b.status].filter((s) => s === 'skipped').length, 1);
});

import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import multer from 'multer';
import { z } from 'zod';
import { HttpError } from '../lib/errors.js';
import { parse } from '../lib/validate.js';
import { ensureDirs, readHead, safeUnlink, sha256File, sniff } from '../lib/storage.js';
import { runSync } from '../sync.js';

const MAX_VIDEO_MB = () => Number(process.env.MAX_UPLOAD_MB) || 500;
const maxBytes = () => Math.max(1, Math.floor(MAX_VIDEO_MB() * 1024 * 1024));
const slug = (s) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'title';
const STATUSES = ['draft', 'published', 'unpublished', 'archived'];

const titleBody = z.object({
  title: z.string().trim().min(1).max(200),
  type: z.enum(['movie', 'series']).default('movie'),
  language: z.string().trim().min(1).max(30),
  genres: z.array(z.string().trim().min(1).max(30)).min(1).max(8),
  categories: z.array(z.string().trim().min(1).max(40)).max(10).default([]),
  year: z.number().int().min(1888).max(2100),
  releaseDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  rating: z.number().min(0).max(10).default(0),
  runtimeMinutes: z.number().int().min(1).max(1000).optional(),
  description: z.string().trim().max(4000).default(''),
  director: z.string().trim().max(100).optional(),
  poster: z.string().max(500).optional(),
  backdrop: z.string().max(500).optional(),
});
const patchBody = titleBody.partial();
const fmtRuntime = (m) => (m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : `${m}m`);
const licenseField = z.string().trim().min(5, 'License / authorisation note is required (min 5 characters)').max(500);

export function adminRoutes({ db, auth, providerCacheClear = () => {} }) {
  const r = express.Router();
  const root = ensureDirs();
  r.use(auth.requireAdmin); // every admin endpoint requires a valid admin token, checked against the database role

  const upload = multer({
    storage: multer.diskStorage({ destination: path.join(root, 'tmp'), filename: (_q, _f, cb) => cb(null, crypto.randomUUID()) }),
    limits: { fileSize: maxBytes(), files: 1 },
  });
  const uploadOne = (field) => (req, res, next) =>
    upload.single(field)(req, res, (err) => {
      if (!err) return next();
      next(err.code === 'LIMIT_FILE_SIZE' ? new HttpError(413, 'FILE_TOO_LARGE', `File exceeds the ${MAX_VIDEO_MB()} MB limit.`) : new HttpError(400, 'UPLOAD_ERROR', err.message));
    });

  const getTitle = async (id) => {
    const { rows } = await db.query('SELECT * FROM titles WHERE id = $1', [id]);
    if (!rows[0]) throw new HttpError(404, 'NOT_FOUND', 'Title not found.');
    return rows[0];
  };
  const taxonomy = async (kind) => new Set((await db.query('SELECT name FROM taxonomy WHERE kind = $1', [kind])).rows.map((x) => x.name));
  async function checkTaxonomy(b) {
    if (b.language && !(await taxonomy('language')).has(b.language)) throw new HttpError(400, 'VALIDATION_ERROR', `Unknown language "${b.language}". Add it under Languages first.`);
    if (b.genres) {
      const known = await taxonomy('genre');
      const bad = b.genres.filter((g) => !known.has(g));
      if (bad.length) throw new HttpError(400, 'VALIDATION_ERROR', `Unknown genre(s): ${bad.join(', ')}. Add them under Genres first.`);
    }
  }
  const extraOf = (b, prev = {}) => ({ ...prev, ...(b.director !== undefined && { director: b.director }) });

  // ---------- status & monitoring ----------
  r.get('/status', async (_req, res, next) => {
    try {
      const [counts, assets, lastSync, failures, perr, users] = await Promise.all([
        db.query('SELECT status, count(*)::int AS n FROM titles GROUP BY status'),
        db.query(`SELECT status, count(*)::int AS n, coalesce(sum(size_bytes),0)::bigint AS bytes FROM video_assets GROUP BY status`),
        db.query('SELECT * FROM sync_logs ORDER BY id DESC LIMIT 1'),
        db.query(`SELECT count(*)::int AS n FROM sync_failures WHERE created_at > now() - interval '7 days'`),
        db.query(`SELECT count(*)::int AS n FROM playback_errors WHERE created_at > now() - interval '24 hours'`),
        db.query('SELECT count(*)::int AS n FROM users'),
      ]);
      let disk = null;
      try {
        const s = await fs.promises.statfs(root);
        disk = { freeBytes: Number(s.bavail) * Number(s.bsize), totalBytes: Number(s.blocks) * Number(s.bsize) };
      } catch {
        /* statfs unsupported */
      }
      res.json({
        database: 'ok',
        uptimeSeconds: Math.round(process.uptime()),
        titles: Object.fromEntries(counts.rows.map((x) => [x.status, x.n])),
        videoAssets: assets.rows,
        storage: { dir: 'MEDIA_DIR', persistentWarning: 'Local disk may be ephemeral on your host.', ...disk },
        lastSync: lastSync.rows[0] ?? null,
        syncFailuresLast7d: failures.rows[0].n,
        playbackErrorsLast24h: perr.rows[0].n,
        users: users.rows[0].n,
        tmdbConfigured: Boolean(process.env.TMDB_API_KEY || process.env.TMDB_READ_TOKEN),
      });
    } catch (e) {
      next(e);
    }
  });

  // ---------- titles ----------
  r.get('/titles', async (req, res, next) => {
    try {
      const p = [];
      const c = ['1=1'];
      const status = String(req.query.status ?? '');
      if (STATUSES.includes(status)) (p.push(status), c.push(`t.status = $${p.length}`));
      const q = String(req.query.q ?? '').trim().slice(0, 100);
      if (q) (p.push(`%${q.replace(/[\\%_]/g, '\\$&')}%`), c.push(`t.title ILIKE $${p.length}`));
      const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
      const { rows } = await db.query(
        `SELECT t.id, t.title, t.type, t.language, t.year, t.status, t.source, t.locked, t.updated_at,
           (SELECT count(*)::int FROM video_assets v WHERE v.title_id = t.id AND v.status = 'validated') AS videos
         FROM titles t WHERE ${c.join(' AND ')} ORDER BY t.updated_at DESC LIMIT 50 OFFSET ${(page - 1) * 50}`,
        p,
      );
      res.json({ items: rows });
    } catch (e) {
      next(e);
    }
  });

  r.get('/titles/:id', async (req, res, next) => {
    try {
      const t = await getTitle(req.params.id);
      const assets = await db.query('SELECT id, kind, label, mime, size_bytes, sha256, status, license_note, external_url, created_at FROM video_assets WHERE title_id = $1 ORDER BY created_at', [t.id]);
      res.json({ title: t, assets: assets.rows });
    } catch (e) {
      next(e);
    }
  });

  r.post('/titles', async (req, res, next) => {
    try {
      const b = parse(titleBody, req.body);
      await checkTaxonomy(b);
      const dup = await db.query(`SELECT id FROM titles WHERE lower(title) = lower($1) AND year = $2 AND type = $3 LIMIT 1`, [b.title, b.year, b.type]);
      if (dup.rowCount) throw new HttpError(409, 'DUPLICATE', `A ${b.type} "${b.title}" (${b.year}) already exists (id: ${dup.rows[0].id}).`);
      let id = `${slug(b.title)}-${b.year}`;
      if ((await db.query('SELECT 1 FROM titles WHERE id = $1', [id])).rowCount) id += `-${crypto.randomBytes(2).toString('hex')}`;
      await db.query(
        `INSERT INTO titles (id, type, title, language, genres, categories, year, release_date, rating, runtime_minutes, duration, description, poster, backdrop, extra, source, locked, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'manual',true,'draft')`,
        [id, b.type, b.title, b.language, b.genres, b.categories, b.year, b.releaseDate ?? null, b.rating, b.runtimeMinutes ?? null, b.runtimeMinutes ? fmtRuntime(b.runtimeMinutes) : null, b.description, b.poster ?? null, b.backdrop ?? null, extraOf(b)],
      );
      providerCacheClear();
      res.status(201).json({ title: await getTitle(id) });
    } catch (e) {
      next(e);
    }
  });

  r.patch('/titles/:id', async (req, res, next) => {
    try {
      const cur = await getTitle(req.params.id);
      const b = parse(patchBody, req.body);
      await checkTaxonomy(b);
      const m = {
        title: b.title ?? cur.title, type: b.type ?? cur.type, language: b.language ?? cur.language, genres: b.genres ?? cur.genres,
        categories: b.categories ?? cur.categories, year: b.year ?? cur.year, release_date: b.releaseDate ?? cur.release_date, rating: b.rating ?? cur.rating,
        runtime: b.runtimeMinutes ?? cur.runtime_minutes, description: b.description ?? cur.description, poster: b.poster ?? cur.poster, backdrop: b.backdrop ?? cur.backdrop,
      };
      const dup = await db.query(`SELECT id FROM titles WHERE lower(title) = lower($1) AND year = $2 AND type = $3 AND id <> $4 LIMIT 1`, [m.title, m.year, m.type, cur.id]);
      if (dup.rowCount) throw new HttpError(409, 'DUPLICATE', `Another ${m.type} "${m.title}" (${m.year}) already exists.`);
      // Admin edits lock the record so the automatic sync never overwrites them.
      await db.query(
        `UPDATE titles SET title=$2, type=$3, language=$4, genres=$5, categories=$6, year=$7, release_date=$8, rating=$9, runtime_minutes=$10, duration=$11,
           description=$12, poster=$13, backdrop=$14, extra=$15, locked=true, updated_at=now() WHERE id=$1`,
        [cur.id, m.title, m.type, m.language, m.genres, m.categories, m.year, m.release_date, m.rating, m.runtime, m.runtime ? fmtRuntime(m.runtime) : cur.duration, m.description, m.poster, m.backdrop, extraOf(b, cur.extra)],
      );
      providerCacheClear();
      res.json({ title: await getTitle(cur.id) });
    } catch (e) {
      next(e);
    }
  });

  r.post('/titles/:id/status', async (req, res, next) => {
    try {
      const { status } = parse(z.object({ status: z.enum(STATUSES) }), req.body);
      const t = await getTitle(req.params.id);
      if (status === 'published' && (!t.description || !t.poster)) throw new HttpError(422, 'INCOMPLETE', 'Add a description and poster before publishing.');
      await db.query('UPDATE titles SET status = $2, updated_at = now() WHERE id = $1', [t.id, status]);
      providerCacheClear();
      res.json({ title: await getTitle(t.id) });
    } catch (e) {
      next(e);
    }
  });

  // "Delete" archives the title (hidden everywhere, recoverable). Nothing is ever hard-deleted from the UI/API.
  r.delete('/titles/:id', async (req, res, next) => {
    try {
      const t = await getTitle(req.params.id);
      await db.query(`UPDATE titles SET status = 'archived', updated_at = now() WHERE id = $1`, [t.id]);
      providerCacheClear();
      res.json({ ok: true, archived: t.id });
    } catch (e) {
      next(e);
    }
  });

  // ---------- images (poster / backdrop) ----------
  r.post('/titles/:id/image/:slot', uploadOne('file'), async (req, res, next) => {
    const f = req.file;
    try {
      if (!['poster', 'backdrop'].includes(req.params.slot)) throw new HttpError(400, 'VALIDATION_ERROR', 'Slot must be poster or backdrop.');
      const t = await getTitle(req.params.id);
      if (!f) throw new HttpError(400, 'VALIDATION_ERROR', 'Choose an image file.');
      const kind = sniff(readHead(f.path));
      if (kind?.kind !== 'image' || f.size > 8 * 1024 * 1024) throw new HttpError(415, 'UNSUPPORTED_FILE', 'Upload a JPEG, PNG or WebP image up to 8 MB.');
      const name = `${t.id}-${req.params.slot}-${crypto.randomBytes(3).toString('hex')}${kind.ext}`;
      await fs.promises.rename(f.path, path.join(root, 'images', name));
      const url = `/media/images/${name}`;
      await db.query(`UPDATE titles SET ${req.params.slot} = $2, locked = true, updated_at = now() WHERE id = $1`, [t.id, url]);
      providerCacheClear();
      res.json({ url });
    } catch (e) {
      if (f) await safeUnlink(f.path);
      next(e);
    }
  });

  // ---------- video / subtitle upload ----------
  r.post('/titles/:id/video', uploadOne('file'), async (req, res, next) => {
    const f = req.file;
    try {
      const t = await getTitle(req.params.id);
      if (!f) throw new HttpError(400, 'VALIDATION_ERROR', 'Choose a video file.');
      const license = parse(licenseField, req.body.licenseNote);
      const wantSubtitle = req.body.kind === 'subtitle';
      const kind = sniff(readHead(f.path));
      if (!kind || kind.kind !== (wantSubtitle ? 'subtitle' : 'video')) throw new HttpError(415, 'UNSUPPORTED_FILE', wantSubtitle ? 'Subtitles must be WebVTT (.vtt) files.' : 'Only MP4 (H.264/AAC) and WebM videos are accepted.');
      const sha = await sha256File(f.path);
      const dup = await db.query(`SELECT title_id FROM video_assets WHERE sha256 = $1 AND kind = 'file'`, [sha]);
      if (dup.rowCount) throw new HttpError(409, 'DUPLICATE', `This exact file is already attached to "${dup.rows[0].title_id}".`);
      const dir = wantSubtitle ? 'subtitles' : 'videos';
      const rel = path.join(dir, `${crypto.randomUUID()}${kind.ext}`);
      await fs.promises.rename(f.path, path.join(root, rel));
      // Integrity check: re-hash the stored file and compare before the asset becomes playable.
      const stored = await sha256File(path.join(root, rel));
      const ok = stored === sha;
      const { rows } = await db.query(
        `INSERT INTO video_assets (title_id, kind, label, storage_path, mime, size_bytes, sha256, status, license_note, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id, kind, label, status, size_bytes, sha256`,
        [t.id, wantSubtitle ? 'subtitle' : 'file', String(req.body.label ?? '').slice(0, 40), rel, kind.mime, f.size, wantSubtitle ? null : sha, ok ? 'validated' : 'failed', license, req.user.id],
      );
      providerCacheClear();
      res.status(201).json({ asset: rows[0], verified: ok });
    } catch (e) {
      if (f) await safeUnlink(f.path);
      next(e);
    }
  });

  // Attach an externally hosted HLS stream (e.g. your licensed CDN). It must be https and return a real playlist.
  r.post('/titles/:id/hls', async (req, res, next) => {
    try {
      const t = await getTitle(req.params.id);
      const b = parse(z.object({ url: z.string().url().max(1000).refine((u) => u.startsWith('https://') && /\.m3u8(\?|$)/i.test(u), 'Must be an https .m3u8 URL'), label: z.string().max(40).default(''), licenseNote: licenseField }), req.body);
      let head;
      try {
        const resp = await fetch(b.url, { signal: AbortSignal.timeout(8000) });
        head = resp.ok ? (await resp.text()).slice(0, 20) : '';
      } catch {
        head = '';
      }
      if (!head.startsWith('#EXTM3U')) throw new HttpError(422, 'INVALID_STREAM', 'The URL did not return a valid HLS playlist.');
      const { rows } = await db.query(
        `INSERT INTO video_assets (title_id, kind, label, external_url, mime, status, license_note, created_by) VALUES ($1,'hls',$2,$3,'application/vnd.apple.mpegurl','validated',$4,$5) RETURNING id, kind, label, status`,
        [t.id, b.label, b.url, b.licenseNote, req.user.id],
      );
      providerCacheClear();
      res.status(201).json({ asset: rows[0] });
    } catch (e) {
      next(e);
    }
  });

  // Removing an asset only makes it unavailable (status=failed); the stored file is kept for recovery.
  r.post('/assets/:id/disable', async (req, res, next) => {
    try {
      const { rowCount } = await db.query(`UPDATE video_assets SET status = 'failed' WHERE id = $1`, [req.params.id]);
      if (!rowCount) throw new HttpError(404, 'NOT_FOUND', 'Asset not found.');
      providerCacheClear();
      res.json({ ok: true });
    } catch (e) {
      next(e);
    }
  });

  // ---------- languages / genres / categories ----------
  r.get('/taxonomy', async (_req, res, next) => {
    try {
      const { rows } = await db.query('SELECT kind, name FROM taxonomy ORDER BY kind, name');
      res.json({ language: rows.filter((x) => x.kind === 'language').map((x) => x.name), genre: rows.filter((x) => x.kind === 'genre').map((x) => x.name), category: rows.filter((x) => x.kind === 'category').map((x) => x.name) });
    } catch (e) {
      next(e);
    }
  });
  r.post('/taxonomy', async (req, res, next) => {
    try {
      const b = parse(z.object({ kind: z.enum(['language', 'genre', 'category']), name: z.string().trim().min(1).max(40) }), req.body);
      await db.query('INSERT INTO taxonomy (kind, name) VALUES ($1, $2) ON CONFLICT DO NOTHING', [b.kind, b.name]);
      res.status(201).json({ ok: true });
    } catch (e) {
      next(e);
    }
  });
  r.delete('/taxonomy/:kind/:name', async (req, res, next) => {
    try {
      const { kind, name } = req.params;
      const col = { language: 'language = $1', genre: '$1 = ANY(genres)', category: '$1 = ANY(categories)' }[kind];
      if (!col) throw new HttpError(400, 'VALIDATION_ERROR', 'Unknown kind.');
      const used = await db.query(`SELECT count(*)::int AS n FROM titles WHERE ${col} AND status <> 'archived'`, [name]);
      if (used.rows[0].n) throw new HttpError(409, 'IN_USE', `"${name}" is used by ${used.rows[0].n} title(s).`);
      await db.query('DELETE FROM taxonomy WHERE kind = $1 AND name = $2', [kind, name]);
      res.json({ ok: true });
    } catch (e) {
      next(e);
    }
  });

  // ---------- sync history ----------
  r.get('/sync/logs', async (_req, res, next) => {
    try {
      res.json({ items: (await db.query('SELECT * FROM sync_logs ORDER BY id DESC LIMIT 50')).rows });
    } catch (e) {
      next(e);
    }
  });
  r.get('/sync/failures', async (_req, res, next) => {
    try {
      res.json({ items: (await db.query('SELECT * FROM sync_failures ORDER BY id DESC LIMIT 100')).rows });
    } catch (e) {
      next(e);
    }
  });
  r.post('/sync/run', async (req, res, next) => {
    try {
      res.status(202).json(await runSync({ db, trigger: 'manual', force: true }));
      providerCacheClear();
    } catch (e) {
      next(e);
    }
  });
  r.get('/playback-errors', async (_req, res, next) => {
    try {
      res.json({ items: (await db.query('SELECT * FROM playback_errors ORDER BY id DESC LIMIT 100')).rows });
    } catch (e) {
      next(e);
    }
  });
  return r;
}

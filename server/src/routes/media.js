import express from 'express';
import path from 'node:path';
import { z } from 'zod';
import { HttpError } from '../lib/errors.js';
import { parse } from '../lib/validate.js';
import { mediaDir } from '../lib/storage.js';

const errSchema = z.object({ titleId: z.string().max(200).optional(), message: z.string().trim().min(1).max(500) });

/** Secure playback: sources are returned with short-lived signed URLs; storage paths and credentials never leave the server. */
export function mediaRoutes({ db, auth }) {
  const r = express.Router();

  r.get('/title/:id/playback', async (req, res, next) => {
    try {
      const t = await db.query(`SELECT id FROM titles WHERE id = $1 AND status = 'published'`, [req.params.id]);
      if (!t.rowCount) throw new HttpError(404, 'NOT_FOUND', 'That title is not in the library.');
      const { rows } = await db.query(`SELECT id, kind, label, external_url FROM video_assets WHERE title_id = $1 AND status = 'validated' ORDER BY created_at`, [req.params.id]);
      const src = (a) => (a.kind === 'hls' ? a.external_url : `/api/stream/${a.id}?t=${auth.signMedia(a.id)}`);
      const sources = rows.filter((a) => a.kind !== 'subtitle').map((a) => ({ id: a.id, label: a.label || (a.kind === 'hls' ? 'Auto' : 'Original'), type: a.kind === 'hls' ? 'hls' : 'mp4', src: src(a) }));
      const subtitles = rows.filter((a) => a.kind === 'subtitle').map((a) => ({ id: a.id, label: a.label || 'Subtitles', src: src(a) }));
      res.set('Cache-Control', 'no-store').json({ available: sources.length > 0, sources, subtitles });
    } catch (e) {
      next(e);
    }
  });

  r.get('/stream/:assetId', async (req, res, next) => {
    try {
      const id = auth.verifyMedia(String(req.query.t ?? ''));
      if (!id || id !== req.params.assetId) throw new HttpError(403, 'FORBIDDEN', 'This playback link is invalid or has expired.');
      const { rows } = await db.query(`SELECT a.storage_path, a.mime FROM video_assets a JOIN titles t ON t.id = a.title_id WHERE a.id = $1 AND a.status = 'validated' AND t.status = 'published' AND a.storage_path IS NOT NULL`, [id]);
      if (!rows[0]) throw new HttpError(404, 'NOT_FOUND', 'Video not found.');
      const root = mediaDir();
      const file = path.resolve(root, rows[0].storage_path);
      if (!file.startsWith(root + path.sep)) throw new HttpError(403, 'FORBIDDEN', 'Invalid path.');
      // sendFile implements HTTP Range requests, which seeking and mobile playback need.
      res.set({ 'Content-Type': rows[0].mime, 'Cache-Control': 'private, max-age=300' });
      res.sendFile(file, (err) => err && next(err.code === 'ENOENT' ? new HttpError(404, 'NOT_FOUND', 'Video file is missing from storage.') : err));
    } catch (e) {
      next(e);
    }
  });

  r.post('/playback-error', express.json({ limit: '2kb' }), auth.optionalAuth, async (req, res, next) => {
    try {
      const b = parse(errSchema, req.body);
      await db.query('INSERT INTO playback_errors (title_id, user_id, message) VALUES ($1, $2, $3)', [b.titleId ?? null, req.user?.id ?? null, b.message]);
      res.status(202).json({ ok: true });
    } catch (e) {
      next(e);
    }
  });
  return r;
}

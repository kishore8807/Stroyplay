import express from 'express';
import { z } from 'zod';
import { HttpError } from '../lib/errors.js';
import { parse } from '../lib/validate.js';
import { rowToCard } from '../providers/db.js';

const PLAYABLE = `EXISTS (SELECT 1 FROM video_assets v WHERE v.title_id = t.id AND v.status = 'validated' AND v.kind IN ('file','hls'))`;
const progressSchema = z.object({ position: z.number().min(0).max(1e6), duration: z.number().min(0).max(1e6) });

/** Everything here is scoped to req.user.id: users can only read and write their own data. */
export function userRoutes({ db, auth }) {
  const r = express.Router();
  r.use(express.json({ limit: '10kb' }), auth.requireAuth);

  const titleExists = async (id) => {
    if (!(await db.query(`SELECT 1 FROM titles WHERE id = $1 AND status = 'published'`, [id])).rowCount) throw new HttpError(404, 'NOT_FOUND', 'That title is not in the library.');
  };

  r.get('/watchlist', async (req, res, next) => {
    try {
      const { rows } = await db.query(
        `SELECT t.*, ${PLAYABLE} AS playable FROM watchlist w JOIN titles t ON t.id = w.title_id WHERE w.user_id = $1 AND t.status = 'published' ORDER BY w.added_at DESC`,
        [req.user.id],
      );
      res.json({ items: rows.map(rowToCard) });
    } catch (e) {
      next(e);
    }
  });
  r.put('/watchlist/:id', async (req, res, next) => {
    try {
      await titleExists(req.params.id);
      await db.query('INSERT INTO watchlist (user_id, title_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [req.user.id, req.params.id]);
      res.json({ ok: true });
    } catch (e) {
      next(e);
    }
  });
  r.delete('/watchlist/:id', async (req, res, next) => {
    try {
      await db.query('DELETE FROM watchlist WHERE user_id = $1 AND title_id = $2', [req.user.id, req.params.id]);
      res.json({ ok: true });
    } catch (e) {
      next(e);
    }
  });

  // Watch history doubles as "continue watching": entries that are neither barely started nor finished.
  r.get('/history', async (req, res, next) => {
    try {
      const { rows } = await db.query(
        `SELECT t.*, ${PLAYABLE} AS playable, h.position_seconds, h.duration_seconds, h.updated_at AS watched_at
         FROM watch_history h JOIN titles t ON t.id = h.title_id WHERE h.user_id = $1 AND t.status = 'published' ORDER BY h.updated_at DESC LIMIT 100`,
        [req.user.id],
      );
      const items = rows.map((x) => ({ ...rowToCard(x), position: x.position_seconds, durationSeconds: x.duration_seconds, watchedAt: x.watched_at }));
      res.json({ items, continueWatching: items.filter((i) => i.position > 5 && i.position < i.durationSeconds * 0.95) });
    } catch (e) {
      next(e);
    }
  });
  r.put('/history/:id', async (req, res, next) => {
    try {
      const { position, duration } = parse(progressSchema, req.body);
      await titleExists(req.params.id);
      await db.query(
        `INSERT INTO watch_history (user_id, title_id, position_seconds, duration_seconds) VALUES ($1, $2, $3, $4)
         ON CONFLICT (user_id, title_id) DO UPDATE SET position_seconds = $3, duration_seconds = $4, updated_at = now()`,
        [req.user.id, req.params.id, position, duration],
      );
      res.json({ ok: true });
    } catch (e) {
      next(e);
    }
  });

  // Personalised: boost genres/language from preferences, watch history and watchlist; hide what was already watched.
  r.get('/recommendations', async (req, res, next) => {
    try {
      const { rows } = await db.query(
        `WITH liked AS (
           SELECT unnest(t.genres) AS g FROM titles t WHERE t.id IN (SELECT title_id FROM watch_history WHERE user_id = $1 UNION SELECT title_id FROM watchlist WHERE user_id = $1)
           UNION ALL SELECT unnest($3::text[])
         )
         SELECT t.*, ${PLAYABLE} AS playable,
           (SELECT count(*) FROM liked WHERE liked.g = ANY(t.genres)) * 2 + (CASE WHEN t.language = $2 THEN 5 ELSE 0 END) + t.rating / 2 AS score
         FROM titles t
         WHERE t.status = 'published' AND t.id NOT IN (SELECT title_id FROM watch_history WHERE user_id = $1)
         ORDER BY score DESC, t.popularity DESC LIMIT 20`,
        [req.user.id, req.user.language_pref ?? '', req.user.genre_prefs ?? []],
      );
      res.json({ items: rows.map(rowToCard) });
    } catch (e) {
      next(e);
    }
  });
  return r;
}

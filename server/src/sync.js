import { toCard } from './providers/tmdb.js';

const API = 'https://api.themoviedb.org/3';
const LANG_CODES = { Tamil: 'ta', Telugu: 'te', Malayalam: 'ml', Hindi: 'hi', English: 'en' };
const LOCK_KEY = 727001;
const MIN_INTERVAL_HOURS = 23;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** GET with timeout and bounded retries for temporary failures (network, 429, 5xx). 4xx errors are not retried. */
export async function fetchJson(url, { fetchImpl = fetch, headers = {}, attempts = 3, baseDelayMs = 500 } = {}) {
  let lastErr;
  for (let i = 1; i <= attempts; i++) {
    try {
      const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(10_000) });
      if (res.ok) return await res.json();
      const err = new Error(`TMDB responded ${res.status}`);
      err.retryable = res.status === 429 || res.status >= 500;
      throw err;
    } catch (e) {
      lastErr = e;
      if (e.retryable === false || i === attempts) break;
      await sleep(baseDelayMs * 2 ** (i - 1));
    }
  }
  throw lastErr;
}

/**
 * Discovers recent TMDB releases in every supported language and refreshes already-imported titles.
 * TMDB provides METADATA ONLY. New titles are stored as drafts and are published automatically only once an
 * authorised, validated video asset is attached (see publish pass below). No video links are ever invented.
 */
export async function runSync({ db, env = process.env, fetchImpl = fetch, trigger = 'schedule', force = false, baseDelayMs } = {}) {
  const apiKey = env.TMDB_API_KEY?.trim();
  const token = env.TMDB_READ_TOKEN?.trim();
  if (!apiKey && !token) return { status: 'skipped', message: 'TMDB credentials are not configured.' };

  const lock = await db.connect();
  try {
    if (!(await lock.query('SELECT pg_try_advisory_lock($1) AS ok', [LOCK_KEY])).rows[0].ok) return { status: 'skipped', message: 'Another sync is already running.' };
    if (!force) {
      const recent = await db.query(`SELECT 1 FROM sync_logs WHERE status IN ('success','partial') AND started_at > now() - ($1 || ' hours')::interval LIMIT 1`, [String(MIN_INTERVAL_HOURS)]);
      if (recent.rowCount) return { status: 'skipped', message: 'Already synced within the last 24 hours.' };
    }

    const log = (await db.query(`INSERT INTO sync_logs (trigger) VALUES ($1) RETURNING id`, [trigger])).rows[0].id;
    const stats = { fetched: 0, created: 0, updated: 0, duplicates: 0, published: 0, failed: 0 };
    const fail = async (externalId, message) => {
      stats.failed++;
      await db.query('INSERT INTO sync_failures (log_id, external_id, message) VALUES ($1, $2, $3)', [log, externalId, String(message).slice(0, 500)]);
    };
    const get = (path, params = {}) => {
      const url = new URL(API + path);
      for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
      if (!token) url.searchParams.set('api_key', apiKey);
      return fetchJson(url, { fetchImpl, headers: token ? { Authorization: `Bearer ${token}` } : {}, baseDelayMs });
    };

    async function upsert(raw) {
      if (!raw?.id) throw new Error('Unexpected TMDB response (missing id)');
      stats.fetched++;
      const card = toCard(raw, 'movie');
      const externalId = String(raw.id);
      try {
        const patch = [card.title, card.description, card.rating, card.poster, card.backdrop, card.releaseDate ?? null, card.genres, card.language, card.year, card.duration, Number(raw.popularity) || 0];
        const existing = await db.query(`SELECT id, locked FROM titles WHERE source = 'tmdb' AND external_id = $1`, [externalId]);
        if (existing.rowCount) {
          if (existing.rows[0].locked) return;
          await db.query(
            `UPDATE titles SET title=$2, description=$3, rating=$4, poster=$5, backdrop=$6, release_date=$7, genres=$8, language=$9, year=$10, duration=$11, popularity=$12, updated_at=now() WHERE id=$1`,
            [existing.rows[0].id, ...patch],
          );
          stats.updated++;
          return;
        }
        // Duplicate detection against records from any other source (manual uploads, seed data).
        const dup = await db.query(`SELECT id FROM titles WHERE lower(title) = lower($1) AND year IS NOT DISTINCT FROM $2 AND type = 'movie' LIMIT 1`, [card.title, card.year]);
        if (dup.rowCount) {
          stats.duplicates++;
          return;
        }
        await db.query(
          `INSERT INTO titles (id, type, title, description, rating, poster, backdrop, release_date, genres, language, year, duration, popularity, source, external_id, status)
           VALUES ($1,'movie',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'tmdb',$13,'draft') ON CONFLICT DO NOTHING`,
          [`tmdb-${externalId}`, ...patch, externalId],
        );
        for (const g of card.genres) await db.query(`INSERT INTO taxonomy (kind, name) VALUES ('genre', $1) ON CONFLICT DO NOTHING`, [g]);
        stats.created++;
      } catch (e) {
        await fail(externalId, e.message);
      }
    }

    let fatal = null;
    const since = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
    const today = new Date().toISOString().slice(0, 10);
    for (const [language, code] of Object.entries(LANG_CODES)) {
      try {
        for (const page of [1, 2]) {
          const data = await get('/discover/movie', { with_original_language: code, sort_by: 'primary_release_date.desc', 'primary_release_date.gte': since, 'primary_release_date.lte': today, page });
          for (const raw of data.results ?? []) await upsert(raw);
          if (page >= (data.total_pages ?? 1)) break;
        }
      } catch (e) {
        await fail(`discover:${language}`, e.message);
        fatal = e;
      }
    }

    // Refresh the 50 least recently updated imported titles so metadata changes (ratings, posters) are picked up.
    const stale = await db.query(`SELECT external_id FROM titles WHERE source = 'tmdb' AND locked = false AND status <> 'archived' ORDER BY updated_at ASC LIMIT 50`);
    for (const { external_id } of stale.rows) {
      try {
        await upsert(await get(`/movie/${external_id}`));
      } catch (e) {
        await fail(external_id, e.message);
      }
    }

    // Auto-publish pass: only imported drafts that now have a validated, authorised video and complete metadata.
    const pub = await db.query(
      `UPDATE titles t SET status = 'published', updated_at = now()
       WHERE t.source = 'tmdb' AND t.status = 'draft' AND t.poster IS NOT NULL AND t.description <> ''
         AND EXISTS (SELECT 1 FROM video_assets v WHERE v.title_id = t.id AND v.status = 'validated' AND v.kind IN ('file','hls'))
       RETURNING t.id`,
    );
    stats.published = pub.rowCount;

    const status = stats.failed === 0 ? 'success' : stats.fetched > 0 ? 'partial' : 'failed';
    await db.query(
      `UPDATE sync_logs SET finished_at = now(), status = $2, fetched=$3, created=$4, updated=$5, duplicates=$6, published=$7, failed=$8, message=$9 WHERE id = $1`,
      [log, status, stats.fetched, stats.created, stats.updated, stats.duplicates, stats.published, stats.failed, fatal ? `Some requests failed: ${fatal.message}` : null],
    );
    return { status, id: log, ...stats };
  } finally {
    await lock.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]).catch(() => {});
    lock.release();
  }
}

/**
 * In-process scheduler. It checks hourly and runSync enforces the 24 h spacing, so a restart never causes a double run.
 * Requires a host that keeps the Node process alive; on sleeping/serverless hosts call POST /api/admin/sync/run from an external cron instead.
 */
export function startScheduler(db, opts = {}) {
  const tick = () => runSync({ db, trigger: 'schedule', ...opts }).then((r) => r.status !== 'skipped' && console.log('[sync]', r)).catch((e) => console.error('[sync] failed', e.message));
  const first = setTimeout(tick, 30_000);
  const timer = setInterval(tick, 3600_000);
  first.unref();
  timer.unref();
  return () => (clearTimeout(first), clearInterval(timer));
}

import { HttpError } from '../lib/errors.js';
import { PAGE_SIZE } from '../lib/params.js';
import { TtlCache } from '../lib/cache.js';

const PLAYABLE = `EXISTS (SELECT 1 FROM video_assets v WHERE v.title_id = t.id AND v.status = 'validated' AND v.kind IN ('file','hls'))`;
const COLS = `t.*, ${PLAYABLE} AS playable`;
const ORDER = {
  featured: 't.popularity DESC, t.title',
  popular: 't.popularity DESC, t.title',
  rating: 't.rating DESC, t.popularity DESC',
  newest: 't.release_date DESC NULLS LAST, t.title',
  az: 't.title ASC',
};
const nowIso = () => new Date().toISOString();

export function rowToCard(r) {
  const { cast, castNames, ...extra } = r.extra ?? {};
  return {
    id: r.id,
    title: r.title,
    type: r.type,
    language: r.language,
    genres: r.genres,
    genre: r.genres[0] ?? (r.type === 'series' ? 'Series' : 'Film'),
    year: r.year,
    releaseDate: r.release_date ? new Date(r.release_date).toISOString().slice(0, 10) : undefined,
    rating: Number(r.rating),
    duration: r.duration,
    description: r.description,
    poster: r.poster,
    backdrop: r.backdrop,
    trailer: null,
    playable: Boolean(r.playable),
    ...extra,
  };
}

/** Builds the WHERE clause shared by catalogue and search. Published titles only. */
function where({ type, language, genre, year, q }) {
  const c = [`t.status = 'published'`];
  const p = [];
  const add = (sql, v) => (p.push(v), c.push(sql.replace('?', `$${p.length}`)));
  if (type === 'movie' || type === 'series') add('t.type = ?', type);
  if (language && language !== 'All') add('t.language = ?', language);
  if (genre && genre !== 'All') add('? = ANY(t.genres)', genre);
  if (year) add('t.year = ?', year);
  if (q) {
    p.push(`%${q.replace(/[\\%_]/g, '\\$&')}%`);
    const i = p.length;
    c.push(`(t.title ILIKE $${i} OR t.language ILIKE $${i} OR t.description ILIKE $${i} OR array_to_string(t.genres, ' ') ILIKE $${i} OR array_to_string(t.categories, ' ') ILIKE $${i} OR coalesce(t.extra->>'director','') ILIKE $${i} OR coalesce(t.extra->>'castNames','') ILIKE $${i})`);
  }
  return { sql: c.join(' AND '), params: p };
}

export function createDbProvider(db, { ttlMs = 30_000 } = {}) {
  const cache = new TtlCache(ttlMs);
  const cards = (rows) => rows.map(rowToCard);

  async function list(opts, sort, page, size = PAGE_SIZE) {
    const w = where(opts);
    const total = Number((await db.query(`SELECT count(*) FROM titles t WHERE ${w.sql}`, w.params)).rows[0].count);
    const { rows } = await db.query(
      `SELECT ${COLS} FROM titles t WHERE ${w.sql} ORDER BY ${ORDER[sort] ?? ORDER.featured} LIMIT ${size} OFFSET ${(page - 1) * size}`,
      w.params,
    );
    return { rows, totalResults: total, totalPages: Math.max(1, Math.ceil(total / size)) };
  }

  return {
    name: 'database',
    clearCache: () => cache.clear(),

    /** Used by /api/health. Throws when the database is unreachable. */
    async ping() {
      await db.query('SELECT 1');
    },

    async home({ refresh } = {}) {
      if (!refresh) {
        const hit = cache.get('home');
        if (hit) return hit;
      }
      const { rows } = await db.query(`SELECT ${COLS} FROM titles t WHERE t.status = 'published' ORDER BY t.popularity DESC LIMIT 200`);
      const all = cards(rows);
      const row = (id, title, list) => ({ id, title, items: list.slice(0, 14) });
      const languages = [...new Set(all.map((i) => i.language))];
      const data = {
        hero: all.slice(0, 5),
        rows: [
          row('trending', 'Trending Now', all),
          row('top-rated', 'Top Rated', [...all].sort((a, b) => b.rating - a.rating)),
          row('series', 'Web Series', all.filter((i) => i.type === 'series')),
          ...languages.map((l) => row(l.toLowerCase(), `${l} Cinema`, all.filter((i) => i.language === l))),
        ].filter((r) => r.items.length),
        fetchedAt: nowIso(),
      };
      cache.set('home', data);
      return data;
    },

    async catalog({ type, language, genre, sort, page, year }) {
      const kind = type === 'tv' || type === 'series' ? 'series' : 'movie';
      const { rows, totalResults, totalPages } = await list({ type: kind, language, genre, year }, sort, page);
      const g = await db.query(`SELECT DISTINCT unnest(genres) AS g FROM titles t WHERE t.status='published' AND t.type=$1 ORDER BY 1`, [kind]);
      return { items: cards(rows), totalResults, totalPages, availableGenres: g.rows.map((r) => r.g), fetchedAt: nowIso() };
    },

    async title(id) {
      const { rows } = await db.query(`SELECT ${COLS} FROM titles t WHERE t.id = $1 AND t.status = 'published'`, [id]);
      if (!rows[0]) throw new HttpError(404, 'NOT_FOUND', 'That title is not in the library.');
      const item = rows[0];
      const rel = await db.query(
        `SELECT ${COLS}, (SELECT count(*) FROM unnest(t.genres) g WHERE g = ANY($2)) * 3 + (CASE WHEN t.language = $3 THEN 2 ELSE 0 END) + t.rating / 10 AS score
         FROM titles t WHERE t.status = 'published' AND t.id <> $1 ORDER BY score DESC LIMIT 24`,
        [id, item.genres, item.language],
      );
      const related = cards(rel.rows);
      return {
        title: {
          ...rowToCard(item),
          cast: item.extra?.cast ?? [],
          similar: related.filter((i) => i.type === item.type).slice(0, 12),
          recommendations: related.slice(0, 12),
        },
        fetchedAt: nowIso(),
      };
    },

    async search({ q, type, language, genre, year, page = 1 }) {
      const kind = type === 'tv' ? 'series' : type;
      const { rows, totalResults, totalPages } = await list({ type: kind, language, genre, year, q }, 'featured', page);
      const actors = Object.values(
        Object.fromEntries(
          rows.flatMap((r) => r.extra?.cast ?? []).filter((c) => c.name?.toLowerCase().includes(q.toLowerCase())).map((c) => [c.id, { id: c.id, name: c.name }]),
        ),
      );
      return { items: cards(rows), actors, totalResults, totalPages, fetchedAt: nowIso() };
    },
  };
}

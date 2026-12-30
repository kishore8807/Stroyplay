import 'dotenv/config';
import { createPool, migrate } from './db.js';
import { CATALOG, PEOPLE } from '../data/catalog.js';

// Copies the offline demo catalogue into the database (idempotent, never overwrites or deletes existing rows).
const ROLES = ['Lead', 'Co-lead', 'Supporting', 'Supporting'];
const db = createPool();
if (!db) throw new Error('DATABASE_URL is not set');
await migrate(db);
let added = 0;
for (const i of CATALOG) {
  const cast = i.castIds.map((slug, n) => ({ id: slug, name: PEOPLE[slug], character: ROLES[n] ?? 'Supporting', photo: `/images/actors/${slug}.webp` }));
  const extra = { director: i.director, seasonsCount: i.seasonsCount, episodesCount: i.episodesCount, cast, castNames: cast.map((c) => c.name).join(' ') };
  const r = await db.query(
    `INSERT INTO titles (id, type, title, language, genres, year, release_date, rating, duration, description, poster, backdrop, popularity, extra, source, status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'seed','published') ON CONFLICT (id) DO NOTHING`,
    [i.id, i.type, i.title, i.language, i.genres, i.year, i.releaseDate, i.rating, i.duration, i.description, i.poster, i.backdrop, i.popularity, JSON.stringify(JSON.parse(JSON.stringify(extra)))],
  );
  added += r.rowCount;
}
console.log(`Seeded ${added} new title(s); ${CATALOG.length - added} already present.`);
await db.end();

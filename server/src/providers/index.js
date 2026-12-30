import { localProvider } from './local.js';
import { createTmdbProvider } from './tmdb.js';
import { createDbProvider } from './db.js';

/** Database when a pool is given, else TMDB when credentials exist, otherwise the offline catalogue. */
export function selectProvider(env = process.env, { db } = {}) {
  if (db) return createDbProvider(db);
  const apiKey = env.TMDB_API_KEY?.trim();
  const readToken = env.TMDB_READ_TOKEN?.trim();
  return apiKey || readToken ? createTmdbProvider({ apiKey, readToken }) : localProvider;
}

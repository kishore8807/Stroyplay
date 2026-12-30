import express from 'express';
import { z } from 'zod';
import { rateLimit } from 'express-rate-limit';
import { HttpError } from '../lib/errors.js';
import { hashPassword, checkPassword } from '../lib/auth.js';
import { parse } from '../lib/validate.js';

const credentials = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(8).max(128),
});
const registerSchema = credentials.extend({ displayName: z.string().trim().max(60).default('') });
const profileSchema = z.object({
  displayName: z.string().trim().max(60).optional(),
  languagePref: z.string().trim().max(30).nullable().optional(),
  genrePrefs: z.array(z.string().trim().max(30)).max(10).optional(),
});

const publicUser = (u) => ({ id: u.id, email: u.email, displayName: u.display_name, role: u.role, languagePref: u.language_pref, genrePrefs: u.genre_prefs });

export function authRoutes({ db, auth }) {
  const r = express.Router();
  r.use(express.json({ limit: '10kb' }));
  // Brute-force protection on credential endpoints (stricter than the global API limit).
  r.use(['/login', '/register'], rateLimit({ windowMs: 15 * 60_000, limit: Number(process.env.AUTH_RATE_LIMIT_MAX) || 20, standardHeaders: true, legacyHeaders: false, handler: (_q, _s, next) => next(new HttpError(429, 'RATE_LIMITED', 'Too many attempts. Try again in a few minutes.')) }));

  r.post('/register', async (req, res, next) => {
    try {
      const { email, password, displayName } = parse(registerSchema, req.body);
      const exists = await db.query('SELECT 1 FROM users WHERE lower(email) = $1', [email]);
      if (exists.rowCount) throw new HttpError(409, 'EMAIL_TAKEN', 'An account with this email already exists.');
      // Role is never taken from the request: self-registration always creates a normal user.
      const { rows } = await db.query(
        `INSERT INTO users (email, password_hash, display_name, role) VALUES ($1, $2, $3, 'user') RETURNING id, email, display_name, role, language_pref, genre_prefs`,
        [email, await hashPassword(password), displayName],
      );
      res.status(201).json({ token: auth.sign(rows[0]), user: publicUser(rows[0]) });
    } catch (e) {
      next(e);
    }
  });

  r.post('/login', async (req, res, next) => {
    try {
      const { email, password } = parse(credentials, req.body);
      const { rows } = await db.query('SELECT * FROM users WHERE lower(email) = $1', [email]);
      // Same message for unknown email and wrong password.
      const ok = rows[0] && (await checkPassword(password, rows[0].password_hash));
      if (!ok) throw new HttpError(401, 'INVALID_CREDENTIALS', 'Incorrect email or password.');
      res.json({ token: auth.sign(rows[0]), user: publicUser(rows[0]) });
    } catch (e) {
      next(e);
    }
  });

  // Tokens are stateless; logout is performed by the client discarding its token.
  r.post('/logout', (_req, res) => res.json({ ok: true }));

  r.get('/me', auth.requireAuth, (req, res) => res.json({ user: publicUser(req.user) }));

  r.patch('/me', auth.requireAuth, async (req, res, next) => {
    try {
      const p = parse(profileSchema, req.body);
      const { rows } = await db.query(
        `UPDATE users SET display_name = coalesce($2, display_name), language_pref = CASE WHEN $3::boolean THEN $4 ELSE language_pref END, genre_prefs = coalesce($5, genre_prefs)
         WHERE id = $1 RETURNING id, email, display_name, role, language_pref, genre_prefs`,
        [req.user.id, p.displayName ?? null, 'languagePref' in p, p.languagePref ?? null, p.genrePrefs ?? null],
      );
      res.json({ user: publicUser(rows[0]) });
    } catch (e) {
      next(e);
    }
  });
  return r;
}

/** Creates the first administrator from ADMIN_EMAIL / ADMIN_PASSWORD, only when no admin exists. */
export async function bootstrapAdmin(db, env = process.env) {
  const email = env.ADMIN_EMAIL?.trim().toLowerCase();
  if (!email || !env.ADMIN_PASSWORD) return false;
  if ((await db.query(`SELECT 1 FROM users WHERE role = 'admin' LIMIT 1`)).rowCount) return false;
  if (env.ADMIN_PASSWORD.length < 12) throw new Error('ADMIN_PASSWORD must be at least 12 characters');
  await db.query(
    `INSERT INTO users (email, password_hash, display_name, role) VALUES ($1, $2, 'Administrator', 'admin')
     ON CONFLICT (lower(email)) DO UPDATE SET role = 'admin'`,
    [email, await hashPassword(env.ADMIN_PASSWORD)],
  );
  console.log(`[auth] created first administrator ${email}`);
  return true;
}

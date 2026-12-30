import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { HttpError } from './errors.js';

export const hashPassword = (pw) => bcrypt.hash(pw, 12);
export const checkPassword = (pw, hash) => bcrypt.compare(pw, hash);

export function createAuth({ db, secret }) {
  if (!secret || secret.length < 32) throw new Error('JWT_SECRET must be set to at least 32 characters when DATABASE_URL is used');
  const sign = (user) => jwt.sign({ sub: user.id, role: user.role }, secret, { expiresIn: '7d', issuer: 'storyplay' });
  const signMedia = (assetId) => jwt.sign({ aid: assetId, use: 'media' }, secret, { expiresIn: '15m', issuer: 'storyplay' });
  const verifyMedia = (token) => {
    try {
      const p = jwt.verify(token, secret, { issuer: 'storyplay' });
      return p.use === 'media' ? p.aid : null;
    } catch {
      return null;
    }
  };

  // The role is always re-read from the database so demoting an admin takes effect immediately.
  async function loadUser(req) {
    const header = req.headers.authorization ?? '';
    if (!header.startsWith('Bearer ')) return null;
    let payload;
    try {
      payload = jwt.verify(header.slice(7), secret, { issuer: 'storyplay' });
    } catch {
      return null;
    }
    if (!payload.sub) return null;
    const { rows } = await db.query('SELECT id, email, display_name, role, language_pref, genre_prefs FROM users WHERE id = $1', [payload.sub]);
    return rows[0] ?? null;
  }

  const optionalAuth = async (req, _res, next) => {
    try {
      req.user = await loadUser(req);
      next();
    } catch (e) {
      next(e);
    }
  };
  const requireAuth = async (req, _res, next) => {
    try {
      req.user = await loadUser(req);
      next(req.user ? undefined : new HttpError(401, 'UNAUTHORIZED', 'Please sign in to continue.'));
    } catch (e) {
      next(e);
    }
  };
  const requireAdmin = async (req, _res, next) => {
    try {
      req.user = await loadUser(req);
      if (!req.user) return next(new HttpError(401, 'UNAUTHORIZED', 'Please sign in to continue.'));
      if (req.user.role !== 'admin') return next(new HttpError(403, 'FORBIDDEN', 'Administrator access is required.'));
      next();
    } catch (e) {
      next(e);
    }
  };
  return { sign, signMedia, verifyMedia, optionalAuth, requireAuth, requireAdmin };
}

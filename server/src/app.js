import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import compression from 'compression';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { HttpError } from './lib/errors.js';
import { parseCatalogQuery, parseSearchQuery } from './lib/params.js';
import { createAuth } from './lib/auth.js';
import { mediaDir } from './lib/storage.js';
import { authRoutes } from './routes/auth.js';
import { userRoutes } from './routes/user.js';
import { adminRoutes } from './routes/admin.js';
import { mediaRoutes } from './routes/media.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const wrap = (fn) => (req, res, next) => fn(req, res).then((data) => res.json(data)).catch(next);

// CORS_ORIGINS: comma-separated allowlist. Empty = same-origin only (the Express server also serves the web app).
const parseOrigins = (value = '') => value.split(',').map((o) => o.trim()).filter(Boolean);

export function createApp(
  provider,
  { staticDir = path.resolve(here, '../../dist'), corsOrigins = parseOrigins(process.env.CORS_ORIGINS), rateLimitMax = Number(process.env.RATE_LIMIT_MAX) || 300, db = null, jwtSecret = process.env.JWT_SECRET, mediaOrigins = parseOrigins(process.env.CSP_MEDIA_ORIGINS) } = {},
) {
  const app = express();
  app.disable('x-powered-by');
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          fontSrc: ["'self'", 'https://fonts.gstatic.com'],
          imgSrc: ["'self'", 'data:', 'https://image.tmdb.org'],
          // CSP_MEDIA_ORIGINS: extra https origins (e.g. your licensed HLS CDN) the player may load video from.
          mediaSrc: ["'self'", 'blob:', ...mediaOrigins],
          connectSrc: ["'self'", ...mediaOrigins],
        },
      },
    }),
  );
  app.use(cors({ origin: corsOrigins.length ? corsOrigins : false }));
  app.use(compression());
  app.use(
    '/api',
    rateLimit({
      windowMs: 60_000,
      limit: rateLimitMax,
      standardHeaders: true,
      legacyHeaders: false,
      handler: (_req, _res, next) => next(new HttpError(429, 'RATE_LIMITED', 'Too many requests. Please slow down and try again shortly.')),
    }),
  );

  app.get('/api/health', async (_req, res) => {
    const body = { ok: true, provider: provider.name, uptime: Math.round(process.uptime()), time: new Date().toISOString() };
    try {
      await provider.ping?.();
    } catch {
      body.ok = false;
      body.database = 'unreachable';
    }
    res.status(body.ok ? 200 : 503).json(body);
  });

  if (db) {
    const auth = createAuth({ db, secret: jwtSecret });
    app.use('/media/images', express.static(path.join(mediaDir(), 'images'), { maxAge: '7d', index: false, fallthrough: true }));
    app.use('/api/auth', authRoutes({ db, auth }));
    app.use('/api/me', userRoutes({ db, auth }));
    app.use('/api/admin', express.json({ limit: '50kb' }), adminRoutes({ db, auth, providerCacheClear: () => provider.clearCache?.() }));
    app.use('/api', mediaRoutes({ db, auth }));
  }
  app.get('/api/home', wrap((req) => provider.home({ refresh: req.query.refresh === 'true' })));
  app.get('/api/movies', wrap((req) => provider.catalog({ ...parseCatalogQuery(req.query), type: 'movie' })));
  app.get('/api/series', wrap((req) => provider.catalog({ ...parseCatalogQuery(req.query), type: 'tv' })));
  app.get('/api/title/:id', wrap((req) => provider.title(req.params.id)));
  app.get(
    '/api/search',
    wrap(async (req) => {
      const query = parseSearchQuery(req.query);
      if (query.q.length < 1) return { items: [], actors: [], totalResults: 0, fetchedAt: new Date().toISOString() };
      return provider.search(query);
    }),
  );
  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'NOT_FOUND', 'Unknown API route.')));

  // Serve the built web app (single-page app fallback) when it exists.
  if (fs.existsSync(path.join(staticDir, 'index.html'))) {
    app.use(express.static(staticDir, { maxAge: '1h', index: false }));
    app.get('*', (_req, res) => res.sendFile(path.join(staticDir, 'index.html')));
  }

  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    const status = err instanceof HttpError ? err.status : 500;
    if (status === 500) console.error(err);
    res.status(status).json({ error: { code: err.code ?? 'INTERNAL_ERROR', message: status === 500 ? 'Something went wrong on the server.' : err.message } });
  });

  return app;
}

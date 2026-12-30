import 'dotenv/config';
import { createApp } from './app.js';
import { selectProvider } from './providers/index.js';
import { createPool, migrate } from './db.js';
import { bootstrapAdmin } from './routes/auth.js';
import { startScheduler } from './sync.js';

const db = createPool();
if (db) {
  // Applies pending additive migrations. Fails fast (before accepting traffic) if the database is unreachable.
  await migrate(db);
  await bootstrapAdmin(db);
}
const provider = selectProvider(process.env, { db });
const port = Number(process.env.PORT) || 4000;

const server = createApp(provider, { db }).listen(port, () => {
  const source = { tmdb: 'TMDB', database: 'database', local: 'offline catalogue' }[provider.name];
  console.log(`StoryPlay API on http://localhost:${port} (source: ${source})`);
});

const stopScheduler = db && process.env.SYNC_ENABLED !== 'false' ? startScheduler(db) : () => {};

// Graceful shutdown so in-flight requests finish when the host restarts the process.
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    console.log(`${signal} received, shutting down`);
    stopScheduler();
    server.close(() => (db ? db.end() : Promise.resolve()).finally(() => process.exit(0)));
    setTimeout(() => process.exit(1), 10_000).unref();
  });
}

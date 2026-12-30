import 'dotenv/config';
import { createApp } from './app.js';
import { selectProvider } from './providers/index.js';

const provider = selectProvider();
const port = Number(process.env.PORT) || 4000;

const server = createApp(provider).listen(port, () => {
  console.log(`StoryPlay API on http://localhost:${port} (source: ${provider.name === 'tmdb' ? 'TMDB' : 'offline catalogue'})`);
});

// Graceful shutdown so in-flight requests finish when the host restarts the process.
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    console.log(`${signal} received, shutting down`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10_000).unref();
  });
}

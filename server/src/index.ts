import Fastify from 'fastify';
import fastifyCookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { getMeta, openDatabase, setMeta } from './db/index.ts';
import { MetricsStore } from './db/metrics.ts';
import { AuthService, hashPassword } from './auth/index.ts';
import { ConfigStore } from './settings/store.ts';
import { Runtime } from './runtime.ts';
import { registerRoutes, type Services } from './api/routes.ts';
import { registerSettingsRoutes } from './settings/routes.ts';
import { registerWebSocket } from './api/ws.ts';
import { every } from './util/async.ts';
import { initSecretKey } from './util/crypto.ts';
import { createLogger, setLogLevel } from './util/logger.ts';
import { randomBytes } from 'node:crypto';

const log = createLogger('noc');
const here = dirname(fileURLToPath(import.meta.url));

/** `noc hash-password <password>` — generate a bcrypt hash without booting. */
function handleCliCommand(): boolean {
  const [command, value] = process.argv.slice(2);
  if (command !== 'hash-password') return false;
  if (!value) {
    process.stderr.write('Usage: node dist/index.js hash-password <password>\n');
    process.exit(1);
  }
  process.stdout.write(`${hashPassword(value)}\n`);
  process.exit(0);
}

async function main(): Promise<void> {
  handleCliCommand();

  const configPath = resolve(process.env.NOC_CONFIG ?? '/config/noc.yml');
  const dataPath = resolve(process.env.NOC_DATA ?? '/data/noc.db');

  log.info(`starting NOC (config: ${existsSync(configPath) ? configPath : 'defaults only'}, data: ${dataPath})`);

  const db = openDatabase(dataPath);

  // Secrets stored in the database are encrypted with this key. It is
  // persisted so a restart without NOC_SECRET_KEY can still read them.
  let secretKey = process.env.NOC_SECRET_KEY ?? getMeta(db, 'secret_key');
  if (!secretKey) {
    secretKey = randomBytes(32).toString('hex');
    setMeta(db, 'secret_key', secretKey);
    log.info('generated an encryption key for stored secrets');
  }
  initSecretKey(secretKey);

  const store = new ConfigStore(db, configPath);
  const cfg = store.get();
  setLogLevel(cfg.server.logLevel);

  const metrics = new MetricsStore(db, cfg.collection.retentionRawHours);
  const auth = new AuthService(cfg, db);
  const runtime = new Runtime(store, db, metrics);

  const services: Services = { store, runtime, db, auth, metrics, startedAt: Date.now() };

  const app = Fastify({
    logger: false,
    trustProxy: cfg.server.trustProxy,
    bodyLimit: 1_048_576,
  });

  await app.register(fastifyCookie);
  await app.register(fastifyWebsocket, { options: { maxPayload: 1_048_576 } });
  await registerRoutes(app, services);
  registerSettingsRoutes(app, { store, auth, isReadOnly: () => store.get().server.readOnly });
  registerWebSocket(app, services, auth);

  // Serve the built SPA. In dev the Vite server proxies here instead.
  const webRoot = resolve(process.env.NOC_WEB_ROOT ?? join(here, '../../web/dist'));
  if (existsSync(join(webRoot, 'index.html'))) {
    await app.register(fastifyStatic, { root: webRoot, index: false, wildcard: false });
    // Client-side routing: anything that isn't /api or /ws falls back to index.html.
    app.setNotFoundHandler(async (req, reply) => {
      if (req.url.startsWith('/api') || req.url.startsWith('/ws')) {
        return reply.code(404).send({ error: 'Not found' });
      }
      return reply.type('text/html').sendFile('index.html');
    });
    log.info(`serving UI from ${webRoot}`);
  } else {
    log.warn(`no built UI at ${webRoot} — API only. Run "npm run build" first.`);
  }

  runtime.start();

  // Housekeeping: fold raw samples into rollups and drop expired data.
  const maintenance = new AbortController();
  every(
    5 * 60_000,
    maintenance.signal,
    async () => {
      // Retention is editable at runtime, so re-read it each pass.
      const retention = store.get().collection;
      const rolled = metrics.rollup();
      const pruned = metrics.prune(
        retention.retentionRawHours,
        retention.retentionRollupDays,
        retention.retentionEventDays,
      );
      const removed = Object.values(pruned).reduce((a, b) => a + b, 0);
      if (rolled > 0 || removed > 0) log.debug(`maintenance: ${rolled} rolled up, ${removed} rows pruned`);
    },
    (err) => log.error('maintenance failed', err),
  );

  await app.listen({ port: cfg.server.port, host: cfg.server.host });
  log.info(`listening on http://${cfg.server.host}:${cfg.server.port}`);
  if (!store.get().server.baseUrl) {
    log.warn('server.baseUrl is not set — notifications will not include links back to the dashboard');
  }

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info(`${signal} received, shutting down`);
    maintenance.abort();
    runtime.stop();
    try {
      await app.close();
      db.close();
    } catch (err) {
      log.error('error during shutdown', err);
    }
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('unhandledRejection', (reason) => log.error('unhandled rejection', reason));
}

main().catch((err: unknown) => {
  log.error('failed to start', err);
  process.exit(1);
});

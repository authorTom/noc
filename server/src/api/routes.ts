import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AuthService, SESSION_COOKIE } from '../auth/index.ts';
import { MetricsStore, type EntityType } from '../db/metrics.ts';
import { createLogger } from '../util/logger.ts';
import type { ConfigStore } from '../settings/store.ts';
import type { Runtime } from '../runtime.ts';
import type { DB } from '../db/index.ts';
import type { Snapshot } from '../types.ts';

const log = createLogger('api');

export interface Services {
  /** Live configuration. Always read through this — it changes at runtime. */
  store: ConfigStore;
  /**
   * Subsystems are replaced wholesale when settings change, so routes must go
   * through the runtime rather than capturing a reference at registration.
   */
  runtime: Runtime;
  db: DB;
  auth: AuthService;
  metrics: MetricsStore;
  startedAt: number;
}

const RANGES: Record<string, number> = {
  '15m': 15 * 60_000,
  '1h': 3600_000,
  '6h': 6 * 3600_000,
  '24h': 24 * 3600_000,
  '7d': 7 * 86400_000,
  '30d': 30 * 86400_000,
};

export function buildSnapshot(s: Services): Snapshot {
  return {
    ts: Date.now(),
    hosts: s.runtime.monitor.getHosts(),
    containers: s.runtime.monitor.getContainers(),
    checks: s.runtime.checks.getChecks(),
    alerts: s.runtime.alerts.getActive(),
  };
}

export async function registerRoutes(app: FastifyInstance, s: Services): Promise<void> {
  const { auth } = s;

  /** Rejects the request unless a valid session cookie is present. */
  const requireAuth = async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const token = req.cookies[SESSION_COOKIE];
    if (!auth.verify(token)) {
      await reply.code(401).send({ error: 'Unauthorized' });
    }
  };

  const requireWritable = async (_req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (s.store.get().server.readOnly) {
      await reply.code(403).send({ error: 'Dashboard is running in read-only mode' });
    }
  };

  // ---- Health (unauthenticated, for container healthchecks) ---------------

  app.get('/api/health', async () => ({
    status: 'ok',
    uptimeSec: Math.floor((Date.now() - s.startedAt) / 1000),
    version: process.env.NOC_VERSION ?? 'dev',
  }));

  // ---- Auth --------------------------------------------------------------

  const loginBody = z.object({ username: z.string().min(1), password: z.string().min(1) });

  app.post('/api/auth/login', async (req, reply) => {
    const parsed = loginBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Username and password are required' });

    try {
      const token = auth.login(parsed.data.username, parsed.data.password, req.ip);
      if (!token) {
        log.warn(`failed login for "${parsed.data.username}" from ${req.ip}`);
        return reply.code(401).send({ error: 'Invalid username or password' });
      }
      return reply
        .setCookie(SESSION_COOKIE, token, {
          httpOnly: true,
          sameSite: 'lax',
          path: '/',
          maxAge: auth.cookieMaxAgeSeconds,
          // Only mark Secure when actually served over TLS, or the cookie is dropped on plain LAN HTTP.
          secure: req.protocol === 'https',
        })
        .send({ username: parsed.data.username });
    } catch (err) {
      return reply.code(429).send({ error: (err as Error).message });
    }
  });

  app.post('/api/auth/logout', async (_req, reply) =>
    reply.clearCookie(SESSION_COOKIE, { path: '/' }).send({ ok: true }),
  );

  app.get('/api/auth/me', async (req, reply) => {
    const payload = auth.verify(req.cookies[SESSION_COOKIE]);
    if (!payload) return reply.code(401).send({ error: 'Unauthorized' });
    return { username: payload.sub, authEnabled: auth.enabled, readOnly: s.store.get().server.readOnly };
  });

  const passwordBody = z.object({ currentPassword: z.string(), newPassword: z.string().min(8) });

  app.post('/api/auth/password', { preHandler: requireAuth }, async (req, reply) => {
    const parsed = passwordBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'New password must be at least 8 characters' });
    try {
      auth.changePassword(s.db, parsed.data.currentPassword, parsed.data.newPassword);
      return { ok: true };
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }
  });

  // ---- Overview / hosts / containers --------------------------------------

  app.get('/api/overview', { preHandler: requireAuth }, async () => buildSnapshot(s));

  app.get('/api/hosts', { preHandler: requireAuth }, async () => s.runtime.monitor.getHosts());

  app.get('/api/containers', { preHandler: requireAuth }, async () => s.runtime.monitor.getContainers());

  app.get<{ Params: { hostId: string; id: string } }>(
    '/api/containers/:hostId/:id',
    { preHandler: requireAuth },
    async (req, reply) => {
      const container = s.runtime.monitor.getContainer(req.params.hostId, req.params.id);
      if (!container) return reply.code(404).send({ error: 'Container not found' });
      return container;
    },
  );

  app.get<{ Params: { hostId: string; id: string }; Querystring: { tail?: string } }>(
    '/api/containers/:hostId/:id/logs',
    { preHandler: requireAuth },
    async (req, reply) => {
      const container = s.runtime.monitor.getContainer(req.params.hostId, req.params.id);
      const client = s.runtime.monitor.getClient(req.params.hostId);
      if (!container || !client) return reply.code(404).send({ error: 'Container not found' });

      const tail = Math.min(Math.max(Number(req.query.tail) || 200, 1), 2000);
      try {
        const logs = await client.containerLogs(container.id, tail);
        return { logs, tail };
      } catch (err) {
        return reply.code(502).send({ error: `Could not read logs: ${(err as Error).message}` });
      }
    },
  );

  const ACTIONS = ['start', 'stop', 'restart', 'pause', 'unpause'] as const;

  app.post<{ Params: { hostId: string; id: string; action: string } }>(
    '/api/containers/:hostId/:id/:action',
    { preHandler: [requireAuth, requireWritable] },
    async (req, reply) => {
      const action = req.params.action as (typeof ACTIONS)[number];
      if (!ACTIONS.includes(action)) return reply.code(400).send({ error: `Unknown action "${action}"` });

      const container = s.runtime.monitor.getContainer(req.params.hostId, req.params.id);
      const client = s.runtime.monitor.getClient(req.params.hostId);
      if (!container || !client) return reply.code(404).send({ error: 'Container not found' });

      log.info(`${action} requested for ${container.name} on ${container.hostId}`);
      try {
        switch (action) {
          case 'start':
            await client.startContainer(container.id);
            break;
          case 'stop':
            await client.stopContainer(container.id);
            break;
          case 'restart':
            await client.restartContainer(container.id);
            break;
          case 'pause':
            await client.pauseContainer(container.id);
            break;
          case 'unpause':
            await client.unpauseContainer(container.id);
            break;
        }
        s.db
          .prepare(
            `INSERT INTO events (ts, host_id, source, entity_type, entity_id, entity_label, action, detail)
             VALUES (?, ?, 'noc', 'container', ?, ?, ?, 'requested from dashboard')`,
          )
          .run(Date.now(), container.hostId, container.id, container.name, `manual_${action}`);
        return { ok: true, action };
      } catch (err) {
        return reply.code(502).send({ error: (err as Error).message });
      }
    },
  );

  // ---- Metrics -------------------------------------------------------------

  const seriesQuery = z.object({
    entityType: z.enum(['container', 'host', 'check']),
    entityId: z.string().min(1),
    /** Comma-separated list, so one request can back a whole chart. */
    metrics: z.string().min(1),
    range: z.string().default('1h'),
    maxPoints: z.coerce.number().int().min(10).max(2000).default(400),
  });

  app.get('/api/metrics/series', { preHandler: requireAuth }, async (req, reply) => {
    const parsed = seriesQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid query parameters' });

    const { entityType, entityId, metrics, range, maxPoints } = parsed.data;
    const windowMs = RANGES[range] ?? RANGES['1h']!;
    const to = Date.now();
    const from = to - windowMs;

    const names = metrics.split(',').map((m) => m.trim()).filter(Boolean).slice(0, 12);
    const out: Record<string, ReturnType<MetricsStore['series']>> = {};
    for (const name of names) {
      out[name] = s.metrics.series(entityType as EntityType, entityId, name, from, to, maxPoints);
    }
    return { entityType, entityId, range, from, to, series: out };
  });

  // ---- Checks --------------------------------------------------------------

  app.get('/api/checks', { preHandler: requireAuth }, async () => s.runtime.checks.getChecks());

  app.post<{ Params: { id: string } }>('/api/checks/:id/run', { preHandler: requireAuth }, async (req, reply) => {
    const state = await s.runtime.checks.runNow(req.params.id);
    if (!state) return reply.code(404).send({ error: 'Check not found' });
    return state;
  });

  app.get<{ Params: { id: string }; Querystring: { limit?: string } }>(
    '/api/checks/:id/results',
    { preHandler: requireAuth },
    async (req) => {
      const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 1000);
      return s.db
        .prepare('SELECT ts, ok, latency_ms AS latencyMs, status_code AS statusCode, message FROM check_results WHERE check_id = ? ORDER BY ts DESC LIMIT ?')
        .all(req.params.id, limit);
    },
  );

  // ---- Alerts --------------------------------------------------------------

  app.get('/api/alerts', { preHandler: requireAuth }, async () => s.runtime.alerts.getActive());

  app.get<{ Querystring: { limit?: string; offset?: string; includeActive?: string } }>(
    '/api/alerts/history',
    { preHandler: requireAuth },
    async (req) => {
      const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
      const offset = Math.max(Number(req.query.offset) || 0, 0);
      return s.runtime.alerts.getHistory(limit, offset, req.query.includeActive === 'true');
    },
  );

  app.post<{ Params: { fingerprint: string } }>(
    '/api/alerts/:fingerprint/acknowledge',
    { preHandler: requireAuth },
    async (req, reply) => {
      const alert = s.runtime.alerts.acknowledge(decodeURIComponent(req.params.fingerprint));
      if (!alert) return reply.code(404).send({ error: 'No active alert with that fingerprint' });
      return alert;
    },
  );

  app.post<{ Params: { fingerprint: string } }>(
    '/api/alerts/:fingerprint/dismiss',
    { preHandler: requireAuth },
    async (req, reply) => {
      const ok = s.runtime.alerts.dismiss(decodeURIComponent(req.params.fingerprint));
      if (!ok) return reply.code(404).send({ error: 'No active alert with that fingerprint' });
      return { ok: true };
    },
  );

  // ---- Silences ------------------------------------------------------------

  const silenceBody = z.object({
    pattern: z.string().min(1),
    reason: z.string().default(''),
    durationMinutes: z.number().int().min(1).max(60 * 24 * 30).default(60),
  });

  app.get('/api/silences', { preHandler: requireAuth }, async () => s.runtime.alerts.getSilences());

  app.post('/api/silences', { preHandler: requireAuth }, async (req, reply) => {
    const parsed = silenceBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'A pattern and duration are required' });
    s.runtime.alerts.addSilence(parsed.data.pattern, parsed.data.reason, parsed.data.durationMinutes);
    return s.runtime.alerts.getSilences();
  });

  app.delete<{ Params: { id: string } }>('/api/silences/:id', { preHandler: requireAuth }, async (req, reply) => {
    if (!s.runtime.alerts.removeSilence(Number(req.params.id))) return reply.code(404).send({ error: 'Silence not found' });
    return { ok: true };
  });

  // ---- Events --------------------------------------------------------------

  app.get<{ Querystring: { limit?: string; source?: string } }>(
    '/api/events',
    { preHandler: requireAuth },
    async (req) => {
      const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
      const source = req.query.source;
      const sql = `SELECT ts, host_id AS hostId, source, entity_type AS entityType, entity_id AS entityId,
                          entity_label AS entityLabel, action, detail
                     FROM events ${source ? 'WHERE source = ?' : ''}
                    ORDER BY ts DESC LIMIT ?`;
      return source ? s.db.prepare(sql).all(source, limit) : s.db.prepare(sql).all(limit);
    },
  );

  // ---- Notifications -------------------------------------------------------

  app.get('/api/notifications/channels', { preHandler: requireAuth }, async () => s.runtime.dispatcher.getStatus());

  app.get<{ Querystring: { limit?: string } }>('/api/notifications/log', { preHandler: requireAuth }, async (req) => {
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 500);
    return s.db
      .prepare(
        `SELECT ts, channel_id AS channelId, channel_type AS channelType, fingerprint, kind, ok, error
           FROM notification_log ORDER BY ts DESC LIMIT ?`,
      )
      .all(limit);
  });

  app.post<{ Body: { channelId?: string } }>(
    '/api/notifications/test',
    { preHandler: requireAuth },
    async (req, reply) => {
      const channelId = req.body?.channelId;
      const message = {
        kind: 'test' as const,
        severity: 'info' as const,
        title: 'NOC test notification',
        description: 'If you can read this, alerts from your home lab will reach you here.',
        fields: [
          { name: 'Hosts monitored', value: String(s.runtime.monitor.getHosts().length) },
          { name: 'Containers', value: String(s.runtime.monitor.getContainers().length) },
          { name: 'Checks', value: String(s.runtime.checks.getChecks().length) },
        ],
        url: s.store.get().server.baseUrl || null,
        timestamp: Date.now(),
        alert: null,
      };

      try {
        if (channelId) {
          await s.runtime.dispatcher.dispatchTo(channelId, message);
          return { ok: true, sent: 1 };
        }
        const sent = await s.runtime.dispatcher.dispatch(message);
        if (sent === 0) return reply.code(400).send({ error: 'No notification channels are configured' });
        return { ok: true, sent };
      } catch (err) {
        return reply.code(502).send({ error: (err as Error).message });
      }
    },
  );

  // ---- Config (redacted) ---------------------------------------------------

  app.get('/api/config', { preHandler: requireAuth }, async () => ({
    server: {
      baseUrl: s.store.get().server.baseUrl,
      readOnly: s.store.get().server.readOnly,
    },
    collection: s.store.get().collection,
    dockerHosts: s.store.get().dockerHosts.map((h) => ({
      id: h.id,
      name: h.name ?? h.id,
      enabled: h.enabled,
      type: h.type,
      // Never echo TLS paths or remote addresses beyond what the UI needs.
      target: h.type === 'socket' ? h.socketPath : `${h.host}:${h.port}`,
      metricsProvider: h.metrics.provider,
    })),
    checks: s.store.get().checks.map((c) => ({
      id: c.id,
      name: c.name ?? c.id,
      type: c.type,
      group: c.group,
      enabled: c.enabled,
      intervalSec: c.intervalSec,
    })),
    alerts: { rules: s.store.get().alerts.rules },
    notifications: {
      enabled: s.store.get().notifications.enabled,
      reNotifyMinutes: s.store.get().notifications.reNotifyMinutes,
      notifyOnResolve: s.store.get().notifications.notifyOnResolve,
      quietHours: s.store.get().notifications.quietHours,
    },
  }));
}

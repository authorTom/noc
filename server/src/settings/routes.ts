import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  alertsSchema,
  channelSchema,
  checkSchema,
  collectionSchema,
  dockerHostSchema,
  notificationsSchema,
  ruleSchema,
  serverSchema,
  type ChannelConfig,
  type CheckConfig,
  type Config,
  type DockerHostConfig,
} from '../config.ts';
import { DockerClient } from '../docker/client.ts';
import { NodeExporterCollector } from '../hosts/nodeExporter.ts';
import { SECRET_MASK, hasSecret, resolveSecretUpdate } from '../util/crypto.ts';
import { createLogger } from '../util/logger.ts';
import { exportConfigYaml } from './yaml.ts';
import { ValidationError, type ConfigStore } from './store.ts';
import { SESSION_COOKIE, type AuthService } from '../auth/index.ts';

const log = createLogger('settings-api');

interface Deps {
  store: ConfigStore;
  auth: AuthService;
  /** Read-mode is a config value, so the guard has to re-read it each request. */
  isReadOnly: () => boolean;
}

export function registerSettingsRoutes(app: FastifyInstance, deps: Deps): void {
  const { store, auth } = deps;

  const requireAuth = async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (!auth.verify(req.cookies[SESSION_COOKIE])) await reply.code(401).send({ error: 'Unauthorized' });
  };

  /** Settings are configuration, so read-only mode blocks writing them too. */
  const requireWritable = async (_req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (deps.isReadOnly()) {
      await reply.code(403).send({ error: 'Dashboard is running in read-only mode' });
    }
  };

  const guard = { preHandler: [requireAuth, requireWritable] };

  /** Turns schema and business-rule failures into 400s with a readable message. */
  const handle = async (reply: FastifyReply, fn: () => unknown): Promise<unknown> => {
    try {
      return fn();
    } catch (err) {
      if (err instanceof z.ZodError) return reply.code(400).send({ error: describeZod(err) });
      if (err instanceof ValidationError) return reply.code(400).send({ error: err.message });
      log.error('settings update failed', err);
      return reply.code(500).send({ error: (err as Error).message });
    }
  };

  // ---- Whole document -----------------------------------------------------

  app.get('/api/settings', { preHandler: requireAuth }, async () => redact(store.get(), deps.isReadOnly()));

  // ---- Simple sections ----------------------------------------------------

  // port and host are bound at startup and stay with the environment.
  const editableServerSchema = serverSchema.omit({ port: true, host: true }).partial();

  app.put('/api/settings/server', guard, async (req, reply) =>
    handle(reply, () => {
      const patch = editableServerSchema.parse(req.body);
      const next = { ...store.get().server, ...patch };
      return redact(store.update('server', next), deps.isReadOnly());
    }),
  );

  app.put('/api/settings/collection', guard, async (req, reply) =>
    handle(reply, () => redact(store.update('collection', collectionSchema.parse(req.body)), deps.isReadOnly())),
  );

  app.put('/api/settings/alerts', guard, async (req, reply) =>
    handle(reply, () => redact(store.update('alerts', alertsSchema.parse(req.body)), deps.isReadOnly())),
  );

  /** Notification settings excluding the channel list, which has its own CRUD. */
  app.put('/api/settings/notifications', guard, async (req, reply) =>
    handle(reply, () => {
      const patch = notificationsSchema.omit({ channels: true }).partial().parse(req.body);
      const next = { ...store.get().notifications, ...patch };
      return redact(store.update('notifications', next), deps.isReadOnly());
    }),
  );

  // ---- Docker hosts -------------------------------------------------------

  app.post('/api/settings/docker-hosts', guard, async (req, reply) =>
    handle(reply, () => {
      const host = dockerHostSchema.parse(mergeHostSecrets(req.body, null));
      const hosts = store.get().dockerHosts;
      if (hosts.some((h) => h.id === host.id)) throw new ValidationError(`A host with id "${host.id}" already exists`);
      return redact(store.update('dockerHosts', [...hosts, host]), deps.isReadOnly());
    }),
  );

  app.put<{ Params: { id: string } }>('/api/settings/docker-hosts/:id', guard, async (req, reply) =>
    handle(reply, () => {
      const hosts = store.get().dockerHosts;
      const existing = hosts.find((h) => h.id === req.params.id);
      if (!existing) throw new ValidationError(`No host with id "${req.params.id}"`);
      const updated = dockerHostSchema.parse(mergeHostSecrets(req.body, existing));
      return redact(
        store.update('dockerHosts', hosts.map((h) => (h.id === req.params.id ? updated : h))),
        deps.isReadOnly(),
      );
    }),
  );

  app.delete<{ Params: { id: string } }>('/api/settings/docker-hosts/:id', guard, async (req, reply) =>
    handle(reply, () => {
      const hosts = store.get().dockerHosts;
      if (!hosts.some((h) => h.id === req.params.id)) throw new ValidationError(`No host with id "${req.params.id}"`);
      if (hosts.length === 1) throw new ValidationError('At least one Docker host must remain configured');
      return redact(
        store.update('dockerHosts', hosts.filter((h) => h.id !== req.params.id)),
        deps.isReadOnly(),
      );
    }),
  );

  /** Dials a host without saving it, so the form can be checked before commit. */
  app.post('/api/settings/docker-hosts/test', { preHandler: requireAuth }, async (req, reply) => {
    let host: DockerHostConfig;
    try {
      const existing = store.get().dockerHosts.find((h) => h.id === (req.body as { id?: string })?.id) ?? null;
      host = dockerHostSchema.parse(mergeHostSecrets(req.body, existing));
    } catch (err) {
      return reply.code(400).send({ error: describeZod(err) });
    }

    const client = new DockerClient(host);
    const result: Record<string, unknown> = {};
    try {
      const [version, info] = await Promise.all([client.version(), client.info()]);
      result.docker = {
        ok: true,
        message: `Docker ${version.Version} on ${info.Name} — ${info.ContainersRunning} containers running`,
      };
    } catch (err) {
      result.docker = { ok: false, message: (err as Error).message };
    } finally {
      client.destroy();
    }

    if (host.metrics.provider === 'node-exporter') {
      try {
        const collector = new NodeExporterCollector(
          host.metrics.url,
          host.metrics.timeoutMs,
          host.metrics.username,
          host.metrics.password,
        );
        const m = await collector.collect();
        result.metrics = {
          ok: true,
          message: `node_exporter reachable — ${m.filesystems.length} filesystem(s), ${Math.round(m.memTotalBytes / 1e9)} GB RAM`,
        };
      } catch (err) {
        result.metrics = { ok: false, message: (err as Error).message };
      }
    }

    return result;
  });

  // ---- Checks -------------------------------------------------------------

  app.post('/api/settings/checks', guard, async (req, reply) =>
    handle(reply, () => {
      const check = checkSchema.parse(mergeCheckSecrets(req.body, null));
      const checks = store.get().checks;
      if (checks.some((c) => c.id === check.id)) throw new ValidationError(`A check with id "${check.id}" already exists`);
      return redact(store.update('checks', [...checks, check]), deps.isReadOnly());
    }),
  );

  app.put<{ Params: { id: string } }>('/api/settings/checks/:id', guard, async (req, reply) =>
    handle(reply, () => {
      const checks = store.get().checks;
      const existing = checks.find((c) => c.id === req.params.id);
      if (!existing) throw new ValidationError(`No check with id "${req.params.id}"`);
      const updated = checkSchema.parse(mergeCheckSecrets(req.body, existing));
      return redact(
        store.update('checks', checks.map((c) => (c.id === req.params.id ? updated : c))),
        deps.isReadOnly(),
      );
    }),
  );

  app.delete<{ Params: { id: string } }>('/api/settings/checks/:id', guard, async (req, reply) =>
    handle(reply, () => {
      const checks = store.get().checks;
      if (!checks.some((c) => c.id === req.params.id)) throw new ValidationError(`No check with id "${req.params.id}"`);
      return redact(
        store.update('checks', checks.filter((c) => c.id !== req.params.id)),
        deps.isReadOnly(),
      );
    }),
  );

  // ---- Notification channels ----------------------------------------------

  app.post('/api/settings/channels', guard, async (req, reply) =>
    handle(reply, () => {
      const channel = channelSchema.parse(mergeChannelSecrets(req.body, null));
      const notifications = store.get().notifications;
      if (notifications.channels.some((c) => c.id === channel.id)) {
        throw new ValidationError(`A channel with id "${channel.id}" already exists`);
      }
      return redact(
        store.update('notifications', { ...notifications, channels: [...notifications.channels, channel] }),
        deps.isReadOnly(),
      );
    }),
  );

  app.put<{ Params: { id: string } }>('/api/settings/channels/:id', guard, async (req, reply) =>
    handle(reply, () => {
      const notifications = store.get().notifications;
      const existing = notifications.channels.find((c) => c.id === req.params.id);
      if (!existing) throw new ValidationError(`No channel with id "${req.params.id}"`);
      const updated = channelSchema.parse(mergeChannelSecrets(req.body, existing));
      return redact(
        store.update('notifications', {
          ...notifications,
          channels: notifications.channels.map((c) => (c.id === req.params.id ? updated : c)),
        }),
        deps.isReadOnly(),
      );
    }),
  );

  app.delete<{ Params: { id: string } }>('/api/settings/channels/:id', guard, async (req, reply) =>
    handle(reply, () => {
      const notifications = store.get().notifications;
      if (!notifications.channels.some((c) => c.id === req.params.id)) {
        throw new ValidationError(`No channel with id "${req.params.id}"`);
      }
      return redact(
        store.update('notifications', {
          ...notifications,
          channels: notifications.channels.filter((c) => c.id !== req.params.id),
        }),
        deps.isReadOnly(),
      );
    }),
  );

  // ---- Alert rules ---------------------------------------------------------

  app.post('/api/settings/rules', guard, async (req, reply) =>
    handle(reply, () => {
      const rule = ruleSchema.parse(req.body);
      const rules = store.get().alerts.rules;
      if (rules.some((r) => r.id === rule.id)) throw new ValidationError(`A rule with id "${rule.id}" already exists`);
      return redact(store.update('alerts', { rules: [...rules, rule] }), deps.isReadOnly());
    }),
  );

  app.put<{ Params: { id: string } }>('/api/settings/rules/:id', guard, async (req, reply) =>
    handle(reply, () => {
      const rules = store.get().alerts.rules;
      if (!rules.some((r) => r.id === req.params.id)) throw new ValidationError(`No rule with id "${req.params.id}"`);
      const updated = ruleSchema.parse(req.body);
      return redact(
        store.update('alerts', { rules: rules.map((r) => (r.id === req.params.id ? updated : r)) }),
        deps.isReadOnly(),
      );
    }),
  );

  app.delete<{ Params: { id: string } }>('/api/settings/rules/:id', guard, async (req, reply) =>
    handle(reply, () => {
      const rules = store.get().alerts.rules;
      if (!rules.some((r) => r.id === req.params.id)) throw new ValidationError(`No rule with id "${req.params.id}"`);
      return redact(store.update('alerts', { rules: rules.filter((r) => r.id !== req.params.id) }), deps.isReadOnly());
    }),
  );

  // ---- Export / reload -----------------------------------------------------

  app.get<{ Querystring: { secrets?: string } }>(
    '/api/settings/export',
    { preHandler: requireAuth },
    async (req, reply) => {
      const includeSecrets = req.query.secrets === 'true';
      if (includeSecrets) log.warn('configuration exported WITH secrets');
      const yaml = exportConfigYaml(store.get(), { includeSecrets });
      return reply
        .header('Content-Type', 'application/x-yaml; charset=utf-8')
        .header('Content-Disposition', 'attachment; filename="noc.yml"')
        .send(yaml);
    },
  );

  app.post('/api/settings/reload-from-file', guard, async (_req, reply) =>
    handle(reply, () => {
      const cfg = store.reloadFromFile();
      return redact(cfg, deps.isReadOnly());
    }),
  );
}

/* ---------------------------------------------------------------- helpers */

/**
 * Replaces every stored secret with a mask before the config leaves the
 * server, and reports whether one is set so the UI can say "configured"
 * without ever holding the value.
 */
function redact(cfg: Config, readOnly: boolean): unknown {
  return {
    readOnly,
    envOwned: {
      port: cfg.server.port,
      host: cfg.server.host,
      username: cfg.auth.username,
      authEnabled: cfg.auth.enabled,
    },
    server: {
      baseUrl: cfg.server.baseUrl,
      trustProxy: cfg.server.trustProxy,
      logLevel: cfg.server.logLevel,
      readOnly: cfg.server.readOnly,
    },
    collection: cfg.collection,
    dockerHosts: cfg.dockerHosts.map((h) => ({
      ...h,
      metrics:
        h.metrics.provider === 'node-exporter'
          ? {
              ...h.metrics,
              password: hasSecret(h.metrics.password) ? SECRET_MASK : '',
              passwordSet: hasSecret(h.metrics.password),
            }
          : h.metrics,
    })),
    checks: cfg.checks.map((c) =>
      c.type === 'http'
        ? { ...c, headers: Object.fromEntries(Object.keys(c.headers).map((k) => [k, SECRET_MASK])) }
        : c,
    ),
    notifications: {
      ...cfg.notifications,
      channels: cfg.notifications.channels.map((ch) =>
        ch.type === 'discord'
          ? { ...ch, webhookUrl: hasSecret(ch.webhookUrl) ? SECRET_MASK : '', secretSet: hasSecret(ch.webhookUrl) }
          : { ...ch, botToken: hasSecret(ch.botToken) ? SECRET_MASK : '', secretSet: hasSecret(ch.botToken) },
      ),
    },
    alerts: cfg.alerts,
  };
}

/** Keeps the stored secret when the client sends back the mask untouched. */
function mergeChannelSecrets(body: unknown, existing: ChannelConfig | null): unknown {
  const input = body as Record<string, unknown>;
  if (input?.type === 'discord') {
    const prior = existing?.type === 'discord' ? existing.webhookUrl : '';
    return { ...input, webhookUrl: resolveSecretUpdate(input.webhookUrl as string | undefined, prior) };
  }
  if (input?.type === 'telegram') {
    const prior = existing?.type === 'telegram' ? existing.botToken : '';
    return { ...input, botToken: resolveSecretUpdate(input.botToken as string | undefined, prior) };
  }
  return input;
}

function mergeHostSecrets(body: unknown, existing: DockerHostConfig | null): unknown {
  const input = body as Record<string, unknown>;
  const metrics = input?.metrics as Record<string, unknown> | undefined;
  if (metrics?.provider !== 'node-exporter') return input;

  const prior = existing?.metrics.provider === 'node-exporter' ? (existing.metrics.password ?? '') : '';
  return { ...input, metrics: { ...metrics, password: resolveSecretUpdate(metrics.password as string | undefined, prior) } };
}

function mergeCheckSecrets(body: unknown, existing: CheckConfig | null): unknown {
  const input = body as Record<string, unknown>;
  if (input?.type !== 'http') return input;

  const submitted = (input.headers ?? {}) as Record<string, string>;
  const prior = existing?.type === 'http' ? existing.headers : {};
  const headers = Object.fromEntries(
    Object.entries(submitted).map(([k, v]) => [k, resolveSecretUpdate(v, prior[k] ?? '')]),
  );
  return { ...input, headers };
}

function describeZod(err: unknown): string {
  if (err instanceof z.ZodError) {
    return err.issues.map((i) => `${i.path.join('.') || 'value'}: ${i.message}`).join('; ');
  }
  return (err as Error).message;
}

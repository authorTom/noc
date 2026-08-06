import { readFileSync, existsSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';

/**
 * Configuration is layered: built-in defaults <- YAML file <- environment.
 * `${VAR}` and `${VAR:-fallback}` inside the YAML are expanded from the
 * environment before parsing, so secrets never have to live in the file.
 */

const SEVERITIES = ['info', 'warning', 'critical'] as const;
export type Severity = (typeof SEVERITIES)[number];
export const SEVERITY_RANK: Record<Severity, number> = { info: 0, warning: 1, critical: 2 };

const tlsSchema = z.object({
  ca: z.string().optional(),
  cert: z.string().optional(),
  key: z.string().optional(),
  rejectUnauthorized: z.boolean().default(true),
});

const metricsProviderSchema = z.discriminatedUnion('provider', [
  z.object({
    provider: z.literal('none'),
  }),
  z.object({
    provider: z.literal('procfs'),
    procPath: z.string().default('/proc'),
    sysPath: z.string().default('/sys'),
    rootPath: z.string().default('/'),
    /** Filesystem mountpoints to report. Defaults to whatever `rootPath` maps to. */
    filesystems: z.array(z.string()).default([]),
  }),
  z.object({
    provider: z.literal('node-exporter'),
    url: z.string().url(),
    timeoutMs: z.number().int().positive().default(5000),
    /** Optional Basic-auth for a protected exporter. */
    username: z.string().optional(),
    password: z.string().optional(),
  }),
]);

export type MetricsProviderConfig = z.infer<typeof metricsProviderSchema>;

export const dockerHostSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9_-]*$/i, 'host id must be alphanumeric/dash/underscore'),
    name: z.string().optional(),
    enabled: z.boolean().default(true),
    /** `socket` = unix socket (local or socket-proxy), `tcp` = remote Docker API. */
    type: z.enum(['socket', 'tcp']).default('socket'),
    socketPath: z.string().default('/var/run/docker.sock'),
    host: z.string().optional(),
    port: z.number().int().positive().default(2376),
    tls: tlsSchema.optional(),
    /** Docker API version segment, e.g. "v1.44". Empty string = unversioned. */
    apiVersion: z.string().default(''),
    metrics: metricsProviderSchema.default({ provider: 'none' }),
  })
  .superRefine((v, ctx) => {
    if (v.type === 'tcp' && !v.host) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `docker host "${v.id}" is type tcp but has no host` });
    }
  });

export type DockerHostConfig = z.infer<typeof dockerHostSchema>;

export const checkSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('http'),
    id: z.string(),
    name: z.string().optional(),
    enabled: z.boolean().default(true),
    group: z.string().default('Services'),
    url: z.string().url(),
    method: z.enum(['GET', 'HEAD', 'POST']).default('GET'),
    intervalSec: z.number().int().min(5).default(60),
    timeoutMs: z.number().int().min(500).default(8000),
    expectStatus: z.array(z.number().int()).default([200, 201, 204, 301, 302, 307, 308]),
    /** Substring that must appear in the response body. */
    expectBody: z.string().optional(),
    followRedirects: z.boolean().default(true),
    verifyTls: z.boolean().default(true),
    headers: z.record(z.string()).default({}),
    /** Consecutive failures before the check is considered down. */
    failureThreshold: z.number().int().min(1).default(2),
    /** Warn when response time exceeds this (ms). 0 disables. */
    latencyWarnMs: z.number().int().min(0).default(0),
  }),
  z.object({
    type: z.literal('tcp'),
    id: z.string(),
    name: z.string().optional(),
    enabled: z.boolean().default(true),
    group: z.string().default('Services'),
    host: z.string(),
    port: z.number().int().min(1).max(65535),
    intervalSec: z.number().int().min(5).default(60),
    timeoutMs: z.number().int().min(500).default(5000),
    failureThreshold: z.number().int().min(1).default(2),
    latencyWarnMs: z.number().int().min(0).default(0),
  }),
]);

export type CheckConfig = z.infer<typeof checkSchema>;

export const channelSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('discord'),
    id: z.string(),
    enabled: z.boolean().default(true),
    webhookUrl: z.string().default(''),
    minSeverity: z.enum(SEVERITIES).default('warning'),
    /** Optional @mention prefix, e.g. "<@&1234567890>" for a role ping. */
    mention: z.string().optional(),
  }),
  z.object({
    type: z.literal('telegram'),
    id: z.string(),
    enabled: z.boolean().default(true),
    botToken: z.string().default(''),
    chatId: z.string().default(''),
    minSeverity: z.enum(SEVERITIES).default('warning'),
    /** Telegram topic/thread id for supergroups. */
    messageThreadId: z.number().int().optional(),
  }),
]);

export type ChannelConfig = z.infer<typeof channelSchema>;

export const RULE_TYPES = [
  'container_state',
  'container_health',
  'container_restarts',
  'container_cpu',
  'container_mem',
  'host_unreachable',
  'host_cpu',
  'host_mem',
  'host_disk',
  'check_down',
  'check_latency',
] as const;
export type RuleType = (typeof RULE_TYPES)[number];

export const ruleSchema = z.object({
  id: z.string(),
  type: z.enum(RULE_TYPES),
  enabled: z.boolean().default(true),
  severity: z.enum(SEVERITIES).default('warning'),
  /** Threshold in percent, count, or ms depending on rule type. */
  threshold: z.number().default(0),
  /** Condition must hold this long before firing — suppresses transient spikes. */
  forSec: z.number().int().min(0).default(120),
  /** Glob-ish filters; `*` matches anything. */
  hosts: z.array(z.string()).default(['*']),
  containers: z.array(z.string()).default(['*']),
  checks: z.array(z.string()).default(['*']),
  /** Containers matching these patterns never fire this rule. */
  exclude: z.array(z.string()).default([]),
});

export type RuleConfig = z.infer<typeof ruleSchema>;

export const serverSchema = z.object({
  /** Bound at startup — changing it needs a container restart, so the UI shows it read-only. */
  port: z.number().int().positive().default(8080),
  host: z.string().default('0.0.0.0'),
  /** Used to build links in notifications. */
  baseUrl: z.string().default(''),
  /** Trust X-Forwarded-* — enable only behind your own reverse proxy. */
  trustProxy: z.boolean().default(false),
  logLevel: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  /** Blocks start/stop/restart from the UI — monitoring only. */
  readOnly: z.boolean().default(false),
});

export const authSchema = z.object({
  username: z.string().default('admin'),
  /** bcrypt hash. Prefer NOC_PASSWORD_HASH env; NOC_PASSWORD is hashed at boot. */
  passwordHash: z.string().default(''),
  password: z.string().default(''),
  sessionTtlHours: z.number().int().positive().default(168),
  /** Signing secret; auto-generated and persisted if omitted. */
  jwtSecret: z.string().default(''),
  /** Set false only if you terminate auth at a reverse proxy. */
  enabled: z.boolean().default(true),
});

export const collectionSchema = z.object({
  containerIntervalSec: z.number().int().min(5).default(15),
  hostIntervalSec: z.number().int().min(5).default(15),
  /** Full-resolution samples kept this long. */
  retentionRawHours: z.number().int().min(1).default(24),
  /** 5-minute rollups kept this long. */
  retentionRollupDays: z.number().int().min(1).default(30),
  /** Alert/event history retention. */
  retentionEventDays: z.number().int().min(1).default(90),
});

export const notificationsSchema = z.object({
  enabled: z.boolean().default(true),
  channels: z.array(channelSchema).default([]),
  /** Re-send a still-firing alert after this many minutes. 0 disables. */
  reNotifyMinutes: z.number().int().min(0).default(60),
  /** Notify when an alert clears. */
  notifyOnResolve: z.boolean().default(true),
  quietHours: z
    .object({
      enabled: z.boolean().default(false),
      start: z.string().regex(/^\d{2}:\d{2}$/, 'Use HH:MM').default('23:00'),
      end: z.string().regex(/^\d{2}:\d{2}$/, 'Use HH:MM').default('07:00'),
      /** Severities that still break through quiet hours. */
      allowSeverity: z.enum(SEVERITIES).default('critical'),
    })
    .default({}),
});

export const alertsSchema = z.object({
  rules: z.array(ruleSchema).default([]),
});

const configSchema = z.object({
  server: serverSchema.default({}),
  auth: authSchema.default({}),
  collection: collectionSchema.default({}),
  dockerHosts: z.array(dockerHostSchema).default([]),
  checks: z.array(checkSchema).default([]),
  notifications: notificationsSchema.default({}),
  alerts: alertsSchema.default({}),
});

export type Config = z.infer<typeof configSchema>;

/** Sensible starting rules so a fresh install alerts on the obvious things. */
export const DEFAULT_RULES: RuleConfig[] = [
  { id: 'container-stopped', type: 'container_state', enabled: true, severity: 'critical', threshold: 0, forSec: 60, hosts: ['*'], containers: ['*'], checks: ['*'], exclude: [] },
  { id: 'container-unhealthy', type: 'container_health', enabled: true, severity: 'critical', threshold: 0, forSec: 60, hosts: ['*'], containers: ['*'], checks: ['*'], exclude: [] },
  { id: 'container-restart-loop', type: 'container_restarts', enabled: true, severity: 'critical', threshold: 3, forSec: 0, hosts: ['*'], containers: ['*'], checks: ['*'], exclude: [] },
  { id: 'container-cpu-high', type: 'container_cpu', enabled: true, severity: 'warning', threshold: 90, forSec: 600, hosts: ['*'], containers: ['*'], checks: ['*'], exclude: [] },
  { id: 'container-mem-high', type: 'container_mem', enabled: true, severity: 'warning', threshold: 90, forSec: 600, hosts: ['*'], containers: ['*'], checks: ['*'], exclude: [] },
  { id: 'host-unreachable', type: 'host_unreachable', enabled: true, severity: 'critical', threshold: 0, forSec: 90, hosts: ['*'], containers: ['*'], checks: ['*'], exclude: [] },
  { id: 'host-cpu-high', type: 'host_cpu', enabled: true, severity: 'warning', threshold: 90, forSec: 600, hosts: ['*'], containers: ['*'], checks: ['*'], exclude: [] },
  { id: 'host-mem-high', type: 'host_mem', enabled: true, severity: 'warning', threshold: 92, forSec: 600, hosts: ['*'], containers: ['*'], checks: ['*'], exclude: [] },
  { id: 'host-disk-high', type: 'host_disk', enabled: true, severity: 'warning', threshold: 85, forSec: 300, hosts: ['*'], containers: ['*'], checks: ['*'], exclude: [] },
  { id: 'check-down', type: 'check_down', enabled: true, severity: 'critical', threshold: 0, forSec: 0, hosts: ['*'], containers: ['*'], checks: ['*'], exclude: [] },
  { id: 'check-slow', type: 'check_latency', enabled: true, severity: 'warning', threshold: 2000, forSec: 300, hosts: ['*'], containers: ['*'], checks: ['*'], exclude: [] },
];

/** Expands `${VAR}` / `${VAR:-default}` against process.env. */
function expandEnv(raw: string): string {
  return raw.replace(/\$\{([A-Z0-9_]+)(?::-([^}]*))?\}/gi, (_m, name: string, fallback?: string) => {
    const value = process.env[name];
    if (value !== undefined && value !== '') return value;
    return fallback ?? '';
  });
}

function envNumber(name: string): number | undefined {
  const raw = process.env[name];
  if (!raw) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

export function loadConfig(configPath: string): Config {
  let fileData: unknown = {};
  if (existsSync(configPath)) {
    const raw = expandEnv(readFileSync(configPath, 'utf8'));
    fileData = parseYaml(raw) ?? {};
  }

  const parsed = configSchema.safeParse(fileData);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`).join('\n');
    throw new Error(`Invalid configuration in ${configPath}:\n${issues}`);
  }
  const cfg = parsed.data;

  // Environment always wins over the file.
  const port = envNumber('NOC_PORT');
  if (port) cfg.server.port = port;
  if (process.env.NOC_HOST) cfg.server.host = process.env.NOC_HOST;
  if (process.env.NOC_BASE_URL) cfg.server.baseUrl = process.env.NOC_BASE_URL;
  if (process.env.NOC_LOG_LEVEL) cfg.server.logLevel = process.env.NOC_LOG_LEVEL as Config['server']['logLevel'];
  if (process.env.NOC_TRUST_PROXY) cfg.server.trustProxy = process.env.NOC_TRUST_PROXY === 'true';

  if (process.env.NOC_USERNAME) cfg.auth.username = process.env.NOC_USERNAME;
  if (process.env.NOC_PASSWORD_HASH) cfg.auth.passwordHash = process.env.NOC_PASSWORD_HASH;
  if (process.env.NOC_PASSWORD) cfg.auth.password = process.env.NOC_PASSWORD;
  if (process.env.NOC_JWT_SECRET) cfg.auth.jwtSecret = process.env.NOC_JWT_SECRET;
  if (process.env.NOC_AUTH_ENABLED) cfg.auth.enabled = process.env.NOC_AUTH_ENABLED !== 'false';

  // A bare `docker.sock` mount with no YAML at all should still just work.
  if (cfg.dockerHosts.length === 0) {
    cfg.dockerHosts.push(
      dockerHostSchema.parse({
        id: 'local',
        name: 'Local',
        type: 'socket',
        socketPath: process.env.DOCKER_SOCKET ?? '/var/run/docker.sock',
        metrics: existsSync('/host/proc')
          ? { provider: 'procfs', procPath: '/host/proc', sysPath: '/host/sys', rootPath: '/host/root' }
          : { provider: 'procfs' },
      }),
    );
  }

  if (cfg.alerts.rules.length === 0) cfg.alerts.rules = DEFAULT_RULES;

  // Convenience: a single Discord/Telegram target configured purely by env.
  if (process.env.DISCORD_WEBHOOK_URL && !cfg.notifications.channels.some((c) => c.type === 'discord')) {
    cfg.notifications.channels.push(
      channelSchema.parse({ type: 'discord', id: 'discord', webhookUrl: process.env.DISCORD_WEBHOOK_URL }),
    );
  }
  if (process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID && !cfg.notifications.channels.some((c) => c.type === 'telegram')) {
    cfg.notifications.channels.push(
      channelSchema.parse({
        type: 'telegram',
        id: 'telegram',
        botToken: process.env.TELEGRAM_BOT_TOKEN,
        chatId: process.env.TELEGRAM_CHAT_ID,
      }),
    );
  }

  const seenHosts = new Set<string>();
  for (const h of cfg.dockerHosts) {
    if (seenHosts.has(h.id)) throw new Error(`Duplicate docker host id "${h.id}"`);
    seenHosts.add(h.id);
  }
  const seenChecks = new Set<string>();
  for (const c of cfg.checks) {
    if (seenChecks.has(c.id)) throw new Error(`Duplicate check id "${c.id}"`);
    seenChecks.add(c.id);
  }

  return cfg;
}

/** Case-insensitive glob supporting `*` only — enough for name matching. */
export function globMatch(patterns: string[], value: string): boolean {
  if (patterns.length === 0) return false;
  return patterns.some((p) => {
    if (p === '*') return true;
    const rx = new RegExp('^' + p.split('*').map(escapeRegex).join('.*') + '$', 'i');
    return rx.test(value);
  });
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

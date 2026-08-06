/** Mirrors `server/src/types.ts`. Kept in sync by hand — it is a small surface. */

export type Severity = 'info' | 'warning' | 'critical';
export type HostStatus = 'online' | 'degraded' | 'offline' | 'unknown';
export type ContainerState =
  | 'running'
  | 'exited'
  | 'paused'
  | 'restarting'
  | 'created'
  | 'removing'
  | 'dead'
  | 'unknown';
export type HealthStatus = 'healthy' | 'unhealthy' | 'starting' | 'none';
export type CheckStatus = 'up' | 'down' | 'degraded' | 'unknown';
export type AlertStatus = 'pending' | 'firing' | 'resolved';

export interface HostFilesystem {
  mount: string;
  totalBytes: number;
  usedBytes: number;
  usedPct: number;
}

export interface HostMetrics {
  ts: number;
  cpuPct: number;
  load: [number, number, number];
  memTotalBytes: number;
  memUsedBytes: number;
  memPct: number;
  swapTotalBytes: number;
  swapUsedBytes: number;
  uptimeSec: number;
  filesystems: HostFilesystem[];
  netRxBytesPerSec: number;
  netTxBytesPerSec: number;
  diskReadBytesPerSec: number;
  diskWriteBytesPerSec: number;
  tempC: number | null;
}

export interface DockerHostState {
  id: string;
  name: string;
  status: HostStatus;
  error: string | null;
  lastSeen: number | null;
  info: {
    dockerVersion: string;
    apiVersion: string;
    os: string;
    arch: string;
    kernel: string;
    hostname: string;
    cpus: number;
    memTotal: number;
    containersRunning: number;
    containersStopped: number;
    containersPaused: number;
    images: number;
  } | null;
  metrics: HostMetrics | null;
}

export interface ContainerPort {
  privatePort: number;
  publicPort: number | null;
  type: string;
  ip: string | null;
}

export interface ContainerStats {
  ts: number;
  cpuPct: number;
  cpuPctHost: number;
  memUsedBytes: number;
  memLimitBytes: number;
  memPct: number;
  netRxBytes: number;
  netTxBytes: number;
  netRxBytesPerSec: number;
  netTxBytesPerSec: number;
  blkReadBytes: number;
  blkWriteBytes: number;
  pids: number;
}

export interface ContainerSummary {
  hostId: string;
  hostName: string;
  id: string;
  shortId: string;
  name: string;
  image: string;
  imageId: string;
  state: ContainerState;
  status: string;
  health: HealthStatus;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  exitCode: number | null;
  restartCount: number;
  ports: ContainerPort[];
  labels: Record<string, string>;
  networks: string[];
  composeProject: string | null;
  composeService: string | null;
  restartPolicy: string;
  stats: ContainerStats | null;
}

export interface CheckState {
  id: string;
  name: string;
  type: 'http' | 'tcp';
  group: string;
  target: string;
  enabled: boolean;
  status: CheckStatus;
  lastCheckedAt: number | null;
  latencyMs: number | null;
  message: string | null;
  consecutiveFailures: number;
  uptime24h: number | null;
  uptime7d: number | null;
  lastStatusChangeAt: number | null;
}

export interface Alert {
  fingerprint: string;
  ruleId: string;
  ruleType: string;
  severity: Severity;
  status: AlertStatus;
  entityType: 'container' | 'host' | 'check';
  entityId: string;
  entityLabel: string;
  hostId: string | null;
  title: string;
  description: string;
  value: number | null;
  threshold: number | null;
  startedAt: number;
  firedAt: number | null;
  resolvedAt: number | null;
  lastNotifiedAt: number | null;
  notifyCount: number;
  acknowledgedAt: number | null;
}

export interface Snapshot {
  ts: number;
  hosts: DockerHostState[];
  containers: ContainerSummary[];
  checks: CheckState[];
  alerts: Alert[];
}

export interface SystemEvent {
  ts: number;
  hostId: string | null;
  source: 'docker' | 'noc' | 'check' | 'alert';
  entityType: string | null;
  entityId: string | null;
  entityLabel: string | null;
  action: string;
  detail: string | null;
}

export interface SeriesPoint {
  ts: number;
  value: number;
  min?: number;
  max?: number;
}

export interface SeriesResponse {
  entityType: string;
  entityId: string;
  range: string;
  from: number;
  to: number;
  series: Record<string, SeriesPoint[]>;
}

export interface ChannelStatus {
  id: string;
  type: string;
  enabled: boolean;
  minSeverity: Severity;
  configured: boolean;
  lastError: string | null;
  lastSentAt: number | null;
  sentCount: number;
  failedCount: number;
}

export interface Silence {
  id: number;
  pattern: string;
  reason: string | null;
  createdAt: number;
  expiresAt: number;
}

export interface NotificationLogEntry {
  ts: number;
  channelId: string;
  channelType: string;
  fingerprint: string | null;
  kind: string;
  ok: number;
  error: string | null;
}

export interface AppConfig {
  server: { baseUrl: string; readOnly: boolean };
  collection: {
    containerIntervalSec: number;
    hostIntervalSec: number;
    retentionRawHours: number;
    retentionRollupDays: number;
    retentionEventDays: number;
  };
  dockerHosts: Array<{
    id: string;
    name: string;
    enabled: boolean;
    type: string;
    target: string;
    metricsProvider: string;
  }>;
  checks: Array<{ id: string; name: string; type: string; group: string; enabled: boolean; intervalSec: number }>;
  alerts: {
    rules: Array<{
      id: string;
      type: string;
      enabled: boolean;
      severity: Severity;
      threshold: number;
      forSec: number;
      hosts: string[];
      containers: string[];
      checks: string[];
      exclude: string[];
    }>;
  };
  notifications: {
    enabled: boolean;
    reNotifyMinutes: number;
    notifyOnResolve: boolean;
    quietHours: { enabled: boolean; start: string; end: string; allowSeverity: Severity };
  };
}

export type ServerMessage =
  | { type: 'snapshot'; data: Snapshot }
  | { type: 'hosts'; data: DockerHostState[] }
  | { type: 'containers'; data: ContainerSummary[] }
  | { type: 'checks'; data: CheckState[] }
  | { type: 'alert'; data: Alert }
  | { type: 'alerts'; data: Alert[] }
  | { type: 'event'; data: SystemEvent }
  | { type: 'pong'; data: { ts: number } };

/* ------------------------------------------------------------- settings */

export const SECRET_MASK = '\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022';

export type MetricsProvider = 'none' | 'procfs' | 'node-exporter';

export interface HostMetricsConfig {
  provider: MetricsProvider;
  procPath?: string;
  sysPath?: string;
  rootPath?: string;
  filesystems?: string[];
  url?: string;
  timeoutMs?: number;
  username?: string;
  /** Always the mask when a secret is stored; never the real value. */
  password?: string;
  passwordSet?: boolean;
}

export interface DockerHostSettings {
  id: string;
  name?: string;
  enabled: boolean;
  type: 'socket' | 'tcp';
  socketPath: string;
  host?: string;
  port: number;
  apiVersion: string;
  tls?: { ca?: string; cert?: string; key?: string; rejectUnauthorized: boolean };
  metrics: HostMetricsConfig;
}

export interface HttpCheckSettings {
  type: 'http';
  id: string;
  name?: string;
  enabled: boolean;
  group: string;
  url: string;
  method: 'GET' | 'HEAD' | 'POST';
  intervalSec: number;
  timeoutMs: number;
  expectStatus: number[];
  expectBody?: string;
  followRedirects: boolean;
  verifyTls: boolean;
  headers: Record<string, string>;
  failureThreshold: number;
  latencyWarnMs: number;
}

export interface TcpCheckSettings {
  type: 'tcp';
  id: string;
  name?: string;
  enabled: boolean;
  group: string;
  host: string;
  port: number;
  intervalSec: number;
  timeoutMs: number;
  failureThreshold: number;
  latencyWarnMs: number;
}

export type CheckSettings = HttpCheckSettings | TcpCheckSettings;

export interface DiscordChannelSettings {
  type: 'discord';
  id: string;
  enabled: boolean;
  webhookUrl: string;
  minSeverity: Severity;
  mention?: string;
  secretSet?: boolean;
}

export interface TelegramChannelSettings {
  type: 'telegram';
  id: string;
  enabled: boolean;
  botToken: string;
  chatId: string;
  minSeverity: Severity;
  messageThreadId?: number;
  secretSet?: boolean;
}

export type ChannelSettings = DiscordChannelSettings | TelegramChannelSettings;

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

export interface RuleSettings {
  id: string;
  type: RuleType;
  enabled: boolean;
  severity: Severity;
  threshold: number;
  forSec: number;
  hosts: string[];
  containers: string[];
  checks: string[];
  exclude: string[];
}

export interface Settings {
  readOnly: boolean;
  /** Fields owned by the environment; shown but not editable. */
  envOwned: { port: number; host: string; username: string; authEnabled: boolean };
  server: { baseUrl: string; trustProxy: boolean; logLevel: 'debug' | 'info' | 'warn' | 'error'; readOnly: boolean };
  collection: {
    containerIntervalSec: number;
    hostIntervalSec: number;
    retentionRawHours: number;
    retentionRollupDays: number;
    retentionEventDays: number;
  };
  dockerHosts: DockerHostSettings[];
  checks: CheckSettings[];
  notifications: {
    enabled: boolean;
    channels: ChannelSettings[];
    reNotifyMinutes: number;
    notifyOnResolve: boolean;
    quietHours: { enabled: boolean; start: string; end: string; allowSeverity: Severity };
  };
  alerts: { rules: RuleSettings[] };
}

export interface HostTestResult {
  docker: { ok: boolean; message: string };
  metrics?: { ok: boolean; message: string };
}

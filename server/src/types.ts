import type { Severity } from './config.ts';

export type HostStatus = 'online' | 'degraded' | 'offline' | 'unknown';

export interface DockerHostState {
  id: string;
  name: string;
  status: HostStatus;
  error: string | null;
  lastSeen: number | null;
  /** Populated from Docker `/info` + `/version`. */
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

export interface HostFilesystem {
  mount: string;
  totalBytes: number;
  usedBytes: number;
  usedPct: number;
}

export interface HostMetrics {
  ts: number;
  cpuPct: number;
  /** 1/5/15-minute load averages. */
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
  /** Highest temperature reported by any thermal zone, if available. */
  tempC: number | null;
}

export type ContainerState = 'running' | 'exited' | 'paused' | 'restarting' | 'created' | 'removing' | 'dead' | 'unknown';
export type HealthStatus = 'healthy' | 'unhealthy' | 'starting' | 'none';

export interface ContainerPort {
  privatePort: number;
  publicPort: number | null;
  type: string;
  ip: string | null;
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
  /** "no" | "always" | "unless-stopped" | "on-failure" */
  restartPolicy: string;
  stats: ContainerStats | null;
}

export interface ContainerStats {
  ts: number;
  /** Docker-style: percent of a single core, so it can exceed 100 on multi-core. */
  cpuPct: number;
  /** Share of the whole machine's CPU capacity, 0-100. This is what alert rules use. */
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

export type AlertStatus = 'pending' | 'firing' | 'resolved';

export interface Alert {
  /** Stable identity for an (rule, entity) pair — used for dedupe. */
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

export type CheckStatus = 'up' | 'down' | 'degraded' | 'unknown';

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
  /** Rolling uptime percentages computed from check history. */
  uptime24h: number | null;
  uptime7d: number | null;
  lastStatusChangeAt: number | null;
}

/** Everything the UI needs for a live view, pushed over the WebSocket. */
export interface Snapshot {
  ts: number;
  hosts: DockerHostState[];
  containers: ContainerSummary[];
  checks: CheckState[];
  alerts: Alert[];
}

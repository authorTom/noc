import { DockerClient, DockerApiError } from './client.ts';
import type { DockerContainerListItem, DockerContainerInspect, DockerStats, DockerEvent } from './client.ts';
import { ProcfsCollector } from '../hosts/procfs.ts';
import { NodeExporterCollector } from '../hosts/nodeExporter.ts';
import { MetricsStore, type Sample } from '../db/metrics.ts';
import { bus } from '../events/bus.ts';
import { every, mapLimit, sleep } from '../util/async.ts';
import { createLogger } from '../util/logger.ts';
import type { Config, DockerHostConfig } from '../config.ts';
import type {
  ContainerState,
  ContainerSummary,
  ContainerStats,
  DockerHostState,
  HealthStatus,
  HostMetrics,
} from '../types.ts';
import type { DB } from '../db/index.ts';

const log = createLogger('docker');

/** Docker exposes cumulative network counters; we keep the previous read to derive rates. */
interface NetSnapshot {
  ts: number;
  rx: number;
  tx: number;
}

interface HostRuntime {
  cfg: DockerHostConfig;
  client: DockerClient;
  state: DockerHostState;
  metricsCollector: ProcfsCollector | NodeExporterCollector | null;
  netHistory: Map<string, NetSnapshot>;
  eventsAbort: AbortController | null;
  consecutiveFailures: number;
}

export class DockerMonitor {
  private hosts = new Map<string, HostRuntime>();
  private containers: ContainerSummary[] = [];
  private abort = new AbortController();

  constructor(
    private readonly cfg: Config,
    private readonly db: DB,
    private readonly metrics: MetricsStore,
  ) {
    for (const hostCfg of cfg.dockerHosts) {
      if (!hostCfg.enabled) continue;
      this.hosts.set(hostCfg.id, {
        cfg: hostCfg,
        client: new DockerClient(hostCfg),
        state: {
          id: hostCfg.id,
          name: hostCfg.name ?? hostCfg.id,
          status: 'unknown',
          error: null,
          lastSeen: null,
          info: null,
          metrics: null,
        },
        metricsCollector: buildMetricsCollector(hostCfg),
        netHistory: new Map(),
        eventsAbort: null,
        consecutiveFailures: 0,
      });
    }
  }

  start(): void {
    const signal = this.abort.signal;

    every(
      this.cfg.collection.containerIntervalSec * 1000,
      signal,
      () => this.pollContainers(),
      (e) => log.error('container poll failed', e),
    );

    every(
      this.cfg.collection.hostIntervalSec * 1000,
      signal,
      () => this.pollHostMetrics(),
      (e) => log.error('host metrics poll failed', e),
    );

    for (const rt of this.hosts.values()) this.followEvents(rt);

    log.info(`monitoring ${this.hosts.size} docker host(s): ${[...this.hosts.keys()].join(', ')}`);
  }

  stop(): void {
    this.abort.abort();
    for (const rt of this.hosts.values()) {
      rt.eventsAbort?.abort();
      rt.client.destroy();
    }
  }

  getHosts(): DockerHostState[] {
    return [...this.hosts.values()].map((h) => h.state);
  }

  getContainers(): ContainerSummary[] {
    return this.containers;
  }

  getContainer(hostId: string, id: string): ContainerSummary | undefined {
    return this.containers.find((c) => c.hostId === hostId && (c.id === id || c.shortId === id || c.name === id));
  }

  getClient(hostId: string): DockerClient | undefined {
    return this.hosts.get(hostId)?.client;
  }

  // ---- Polling -----------------------------------------------------------

  private async pollContainers(): Promise<void> {
    const results = await Promise.all([...this.hosts.values()].map((rt) => this.pollHost(rt)));
    this.containers = results.flat().sort((a, b) => a.name.localeCompare(b.name));

    bus.publish({ type: 'containers', data: this.containers });
    bus.publish({ type: 'hosts', data: this.getHosts() });
  }

  private async pollHost(rt: HostRuntime): Promise<ContainerSummary[]> {
    const ts = Date.now();
    try {
      const [info, version] = await Promise.all([rt.client.info(), rt.client.version()]);
      rt.state.info = {
        dockerVersion: version.Version,
        apiVersion: version.ApiVersion,
        os: info.OperatingSystem ?? version.Os,
        arch: info.Architecture ?? version.Arch,
        kernel: info.KernelVersion ?? version.KernelVersion,
        hostname: info.Name,
        cpus: info.NCPU,
        memTotal: info.MemTotal,
        containersRunning: info.ContainersRunning,
        containersStopped: info.ContainersStopped,
        containersPaused: info.ContainersPaused,
        images: info.Images,
      };

      const list = await rt.client.listContainers(true);

      // Inspect gives authoritative health, restart count and exit code —
      // the list endpoint only has a human-readable status string.
      const inspects = await mapLimit(list, 8, async (c) => {
        try {
          return await rt.client.inspectContainer(c.Id);
        } catch {
          return null;
        }
      });

      const running = list.filter((c) => c.State === 'running');
      const statsList = await mapLimit(running, 10, async (c) => {
        try {
          return { id: c.Id, stats: await rt.client.containerStats(c.Id, this.abort.signal) };
        } catch {
          return { id: c.Id, stats: null };
        }
      });
      const statsById = new Map(statsList.map((s) => [s.id, s.stats]));

      const summaries: ContainerSummary[] = [];
      const samples: Sample[] = [];

      for (let i = 0; i < list.length; i++) {
        const item = list[i]!;
        const inspect = inspects[i] ?? null;
        const raw = statsById.get(item.Id) ?? null;
        const stats = raw ? this.computeStats(rt, item.Id, raw, ts) : null;
        const summary = buildSummary(rt, item, inspect, stats);
        summaries.push(summary);

        if (stats) {
          const key = metricKey(rt.cfg.id, summary.name);
          samples.push(
            { entityType: 'container', entityId: key, metric: 'cpu_pct', value: stats.cpuPct },
            { entityType: 'container', entityId: key, metric: 'cpu_pct_host', value: stats.cpuPctHost },
            { entityType: 'container', entityId: key, metric: 'mem_pct', value: stats.memPct },
            { entityType: 'container', entityId: key, metric: 'mem_used', value: stats.memUsedBytes },
            { entityType: 'container', entityId: key, metric: 'net_rx_rate', value: stats.netRxBytesPerSec },
            { entityType: 'container', entityId: key, metric: 'net_tx_rate', value: stats.netTxBytesPerSec },
          );
        }
      }

      this.metrics.write(ts, samples);

      const wasOffline = rt.state.status === 'offline';
      rt.state.status = 'online';
      rt.state.error = null;
      rt.state.lastSeen = ts;
      rt.consecutiveFailures = 0;

      if (wasOffline) {
        this.recordEvent(rt.cfg.id, 'noc', null, null, null, 'host_reconnected', `${rt.state.name} is reachable again`);
        this.followEvents(rt); // the event stream died with the connection
      }

      return summaries;
    } catch (err) {
      rt.consecutiveFailures++;
      const message = err instanceof DockerApiError ? `Docker API: ${err.message}` : (err as Error).message;
      const wasOnline = rt.state.status === 'online';
      rt.state.status = 'offline';
      rt.state.error = message;

      if (wasOnline) {
        log.warn(`host "${rt.cfg.id}" went offline: ${message}`);
        this.recordEvent(rt.cfg.id, 'noc', null, null, null, 'host_unreachable', message);
      } else if (rt.consecutiveFailures === 1) {
        log.warn(`host "${rt.cfg.id}" unreachable: ${message}`);
      }

      // Keep the last known containers visible but mark them unknown.
      return this.containers
        .filter((c) => c.hostId === rt.cfg.id)
        .map((c) => ({ ...c, state: 'unknown' as ContainerState, stats: null }));
    }
  }

  private computeStats(rt: HostRuntime, id: string, raw: DockerStats, ts: number): ContainerStats {
    const cpuDelta = raw.cpu_stats.cpu_usage.total_usage - raw.precpu_stats.cpu_usage.total_usage;
    const sysDelta = (raw.cpu_stats.system_cpu_usage ?? 0) - (raw.precpu_stats.system_cpu_usage ?? 0);
    const cores = raw.cpu_stats.online_cpus ?? raw.cpu_stats.cpu_usage.percpu_usage?.length ?? 1;
    const cpuPct = sysDelta > 0 && cpuDelta > 0 ? clamp((cpuDelta / sysDelta) * cores * 100, 0, cores * 100) : 0;

    // `usage` counts page cache; subtracting inactive_file matches `docker stats`.
    const memRaw = raw.memory_stats.usage ?? 0;
    const inactiveFile = raw.memory_stats.stats?.inactive_file ?? raw.memory_stats.stats?.total_inactive_file ?? 0;
    const memUsed = Math.max(0, memRaw - inactiveFile);
    const memLimit = raw.memory_stats.limit ?? 0;

    let rx = 0;
    let tx = 0;
    for (const net of Object.values(raw.networks ?? {})) {
      rx += net.rx_bytes;
      tx += net.tx_bytes;
    }

    let blkRead = 0;
    let blkWrite = 0;
    for (const entry of raw.blkio_stats?.io_service_bytes_recursive ?? []) {
      const op = entry.op.toLowerCase();
      if (op === 'read') blkRead += entry.value;
      else if (op === 'write') blkWrite += entry.value;
    }

    const prev = rt.netHistory.get(id);
    const elapsed = prev ? (ts - prev.ts) / 1000 : 0;
    const rxRate = prev && elapsed > 0 ? Math.max(0, (rx - prev.rx) / elapsed) : 0;
    const txRate = prev && elapsed > 0 ? Math.max(0, (tx - prev.tx) / elapsed) : 0;
    rt.netHistory.set(id, { ts, rx, tx });

    return {
      ts,
      cpuPct,
      cpuPctHost: cores > 0 ? clamp(cpuPct / cores, 0, 100) : 0,
      memUsedBytes: memUsed,
      memLimitBytes: memLimit,
      memPct: memLimit > 0 ? clamp((memUsed / memLimit) * 100, 0, 100) : 0,
      netRxBytes: rx,
      netTxBytes: tx,
      netRxBytesPerSec: rxRate,
      netTxBytesPerSec: txRate,
      blkReadBytes: blkRead,
      blkWriteBytes: blkWrite,
      pids: raw.pids_stats?.current ?? 0,
    };
  }

  private async pollHostMetrics(): Promise<void> {
    const ts = Date.now();
    const samples: Sample[] = [];

    await Promise.all(
      [...this.hosts.values()].map(async (rt) => {
        if (!rt.metricsCollector) return;
        try {
          const m: HostMetrics = await rt.metricsCollector.collect();
          rt.state.metrics = m;
          samples.push(
            { entityType: 'host', entityId: rt.cfg.id, metric: 'cpu_pct', value: m.cpuPct },
            { entityType: 'host', entityId: rt.cfg.id, metric: 'mem_pct', value: m.memPct },
            { entityType: 'host', entityId: rt.cfg.id, metric: 'mem_used', value: m.memUsedBytes },
            { entityType: 'host', entityId: rt.cfg.id, metric: 'load1', value: m.load[0] },
            { entityType: 'host', entityId: rt.cfg.id, metric: 'net_rx_rate', value: m.netRxBytesPerSec },
            { entityType: 'host', entityId: rt.cfg.id, metric: 'net_tx_rate', value: m.netTxBytesPerSec },
            { entityType: 'host', entityId: rt.cfg.id, metric: 'disk_read_rate', value: m.diskReadBytesPerSec },
            { entityType: 'host', entityId: rt.cfg.id, metric: 'disk_write_rate', value: m.diskWriteBytesPerSec },
          );
          if (m.tempC !== null) {
            samples.push({ entityType: 'host', entityId: rt.cfg.id, metric: 'temp_c', value: m.tempC });
          }
          for (const fs of m.filesystems) {
            samples.push({ entityType: 'host', entityId: rt.cfg.id, metric: `fs_pct:${fs.mount}`, value: fs.usedPct });
          }
        } catch (err) {
          // Metrics being unavailable must not mark the Docker host itself offline.
          if (rt.state.metrics !== null) {
            log.warn(`host metrics for "${rt.cfg.id}" failed: ${(err as Error).message}`);
          }
          rt.state.metrics = null;
        }
      }),
    );

    this.metrics.write(ts, samples);
    bus.publish({ type: 'hosts', data: this.getHosts() });
  }

  // ---- Docker daemon event stream ---------------------------------------

  private followEvents(rt: HostRuntime): void {
    rt.eventsAbort?.abort();
    const controller = new AbortController();
    rt.eventsAbort = controller;

    void (async () => {
      let backoff = 2000;
      while (!controller.signal.aborted && !this.abort.signal.aborted) {
        try {
          await rt.client.followEvents(
            (evt) => this.handleDockerEvent(rt, evt),
            controller.signal,
            { type: ['container'] },
          );
          backoff = 2000; // clean end of stream — reconnect promptly
        } catch (err) {
          if (controller.signal.aborted) return;
          log.debug(`event stream for "${rt.cfg.id}" dropped: ${(err as Error).message}`);
        }
        await sleep(backoff, controller.signal);
        backoff = Math.min(backoff * 2, 60_000);
      }
    })();
  }

  private handleDockerEvent(rt: HostRuntime, evt: DockerEvent): void {
    if (evt.Type !== 'container') return;
    // Ignore the chatty per-exec lifecycle actions from healthchecks.
    if (evt.Action.startsWith('exec_')) return;

    const name = evt.Actor?.Attributes?.name ?? evt.Actor?.ID?.slice(0, 12) ?? 'unknown';
    const image = evt.Actor?.Attributes?.image ?? '';
    const interesting = ['start', 'stop', 'die', 'kill', 'restart', 'oom', 'health_status', 'create', 'destroy', 'pause', 'unpause'];
    const base = evt.Action.split(':')[0]!.trim();
    if (!interesting.includes(base)) return;

    let detail = image;
    if (base === 'die') detail = `exit code ${evt.Actor?.Attributes?.exitCode ?? '?'}`;
    if (base === 'health_status') detail = evt.Action.split(':')[1]?.trim() ?? '';

    this.recordEvent(rt.cfg.id, 'docker', 'container', evt.Actor?.ID ?? null, name, base, detail);

    // A lifecycle change makes the cached view stale — refresh out of band.
    if (['start', 'die', 'stop', 'destroy', 'create', 'restart'].includes(base)) {
      void this.pollContainers().catch(() => {});
    }
  }

  private recordEvent(
    hostId: string | null,
    source: 'docker' | 'noc',
    entityType: string | null,
    entityId: string | null,
    entityLabel: string | null,
    action: string,
    detail: string | null,
  ): void {
    const ts = Date.now();
    try {
      this.db
        .prepare(
          `INSERT INTO events (ts, host_id, source, entity_type, entity_id, entity_label, action, detail)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(ts, hostId, source, entityType, entityId, entityLabel, action, detail);
    } catch (err) {
      log.error('failed to persist event', err);
    }
    bus.publishEvent({ ts, hostId, source, entityType, entityId, entityLabel, action, detail });
  }
}

function buildMetricsCollector(cfg: DockerHostConfig): ProcfsCollector | NodeExporterCollector | null {
  switch (cfg.metrics.provider) {
    case 'procfs':
      return new ProcfsCollector(cfg.metrics.procPath, cfg.metrics.sysPath, cfg.metrics.rootPath, cfg.metrics.filesystems);
    case 'node-exporter':
      return new NodeExporterCollector(cfg.metrics.url, cfg.metrics.timeoutMs, cfg.metrics.username, cfg.metrics.password);
    default:
      return null;
  }
}

function buildSummary(
  rt: HostRuntime,
  item: DockerContainerListItem,
  inspect: DockerContainerInspect | null,
  stats: ContainerStats | null,
): ContainerSummary {
  const name = (item.Names[0] ?? item.Id).replace(/^\//, '');
  const labels = item.Labels ?? {};

  const health: HealthStatus = inspect?.State.Health
    ? (inspect.State.Health.Status as HealthStatus)
    : parseHealthFromStatus(item.Status);

  return {
    hostId: rt.cfg.id,
    hostName: rt.state.name,
    id: item.Id,
    shortId: item.Id.slice(0, 12),
    name,
    image: item.Image,
    imageId: item.ImageID,
    state: (item.State as ContainerState) ?? 'unknown',
    status: item.Status,
    health,
    createdAt: item.Created * 1000,
    startedAt: parseDockerTime(inspect?.State.StartedAt),
    finishedAt: parseDockerTime(inspect?.State.FinishedAt),
    exitCode: inspect?.State.ExitCode ?? null,
    restartCount: inspect?.RestartCount ?? 0,
    ports: (item.Ports ?? []).map((p) => ({
      privatePort: p.PrivatePort,
      publicPort: p.PublicPort ?? null,
      type: p.Type,
      ip: p.IP ?? null,
    })),
    labels,
    networks: Object.keys(item.NetworkSettings?.Networks ?? {}),
    composeProject: labels['com.docker.compose.project'] ?? null,
    composeService: labels['com.docker.compose.service'] ?? null,
    restartPolicy: inspect?.HostConfig?.RestartPolicy?.Name || 'no',
    stats,
  };
}

/** Older daemons only surface health inside the status string, e.g. "Up 3 days (healthy)". */
function parseHealthFromStatus(status: string): HealthStatus {
  if (/\(healthy\)/i.test(status)) return 'healthy';
  if (/\(unhealthy\)/i.test(status)) return 'unhealthy';
  if (/\(health: starting\)/i.test(status)) return 'starting';
  return 'none';
}

/** Docker uses a zero-value timestamp to mean "never". */
function parseDockerTime(value: string | undefined): number | null {
  if (!value || value.startsWith('0001-01-01')) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/** Time-series key for a container — name-based so it survives recreation. */
export function metricKey(hostId: string, containerName: string): string {
  return `${hostId}/${containerName}`;
}

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.min(max, Math.max(min, v));
}

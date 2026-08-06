import type { HostFilesystem, HostMetrics } from '../types.ts';

/**
 * Scrapes a Prometheus `node_exporter` endpoint. This is how remote Docker
 * hosts report CPU/RAM/disk — the Docker API cannot provide it, and running
 * node_exporter is a one-line container on the remote machine.
 */

interface ParsedSample {
  name: string;
  labels: Record<string, string>;
  value: number;
}

interface CounterSnapshot {
  ts: number;
  cpuIdle: number;
  cpuTotal: number;
  rx: number;
  tx: number;
  diskRead: number;
  diskWrite: number;
}

const SKIP_IFACE = /^(lo|docker\d*|br-|veth|virbr|tun|tap|wg\d*|cni|flannel|kube)/;
const SKIP_MOUNT = /^\/(proc|sys|dev|run|var\/lib\/docker|snap|boot\/efi)/;
const SKIP_FSTYPE = new Set(['tmpfs', 'devtmpfs', 'overlay', 'squashfs', 'ramfs', 'autofs', 'iso9660']);

export class NodeExporterCollector {
  private last: CounterSnapshot | null = null;

  constructor(
    private readonly url: string,
    private readonly timeoutMs: number,
    private readonly username?: string,
    private readonly password?: string,
  ) {}

  async collect(): Promise<HostMetrics> {
    const text = await this.scrape();
    const samples = parsePrometheusText(text);
    const now = Date.now();

    const byName = new Map<string, ParsedSample[]>();
    for (const s of samples) {
      const list = byName.get(s.name);
      if (list) list.push(s);
      else byName.set(s.name, [s]);
    }
    const first = (name: string): number | null => byName.get(name)?.[0]?.value ?? null;
    const sum = (name: string, filter?: (s: ParsedSample) => boolean): number =>
      (byName.get(name) ?? []).filter((s) => !filter || filter(s)).reduce((a, s) => a + s.value, 0);

    // CPU: node_exporter reports cumulative seconds per core per mode.
    const cpuTotal = sum('node_cpu_seconds_total');
    const cpuIdle = sum('node_cpu_seconds_total', (s) => s.labels.mode === 'idle' || s.labels.mode === 'iowait');

    const memTotal = first('node_memory_MemTotal_bytes') ?? 0;
    const memAvailable =
      first('node_memory_MemAvailable_bytes') ??
      (first('node_memory_MemFree_bytes') ?? 0) + (first('node_memory_Cached_bytes') ?? 0);
    const swapTotal = first('node_memory_SwapTotal_bytes') ?? 0;
    const swapFree = first('node_memory_SwapFree_bytes') ?? 0;

    const bootTime = first('node_boot_time_seconds');
    const uptimeSec = bootTime ? Math.max(0, Math.floor(now / 1000 - bootTime)) : 0;

    const rx = sum('node_network_receive_bytes_total', (s) => !SKIP_IFACE.test(s.labels.device ?? ''));
    const tx = sum('node_network_transmit_bytes_total', (s) => !SKIP_IFACE.test(s.labels.device ?? ''));
    const diskRead = sum('node_disk_read_bytes_total', (s) => !/^(dm-|loop|ram)/.test(s.labels.device ?? ''));
    const diskWrite = sum('node_disk_written_bytes_total', (s) => !/^(dm-|loop|ram)/.test(s.labels.device ?? ''));

    const prev = this.last;
    const elapsed = prev ? (now - prev.ts) / 1000 : 0;
    const rate = (curr: number, before: number) => (elapsed > 0 ? Math.max(0, (curr - before) / elapsed) : 0);

    let cpuPct = 0;
    if (prev) {
      const totalDelta = cpuTotal - prev.cpuTotal;
      const idleDelta = cpuIdle - prev.cpuIdle;
      if (totalDelta > 0) cpuPct = clampPct(((totalDelta - idleDelta) / totalDelta) * 100);
    }

    const metrics: HostMetrics = {
      ts: now,
      cpuPct,
      load: [first('node_load1') ?? 0, first('node_load5') ?? 0, first('node_load15') ?? 0],
      memTotalBytes: memTotal,
      memUsedBytes: Math.max(0, memTotal - memAvailable),
      memPct: memTotal > 0 ? clampPct(((memTotal - memAvailable) / memTotal) * 100) : 0,
      swapTotalBytes: swapTotal,
      swapUsedBytes: Math.max(0, swapTotal - swapFree),
      uptimeSec,
      filesystems: this.filesystems(byName),
      netRxBytesPerSec: prev ? rate(rx, prev.rx) : 0,
      netTxBytesPerSec: prev ? rate(tx, prev.tx) : 0,
      diskReadBytesPerSec: prev ? rate(diskRead, prev.diskRead) : 0,
      diskWriteBytesPerSec: prev ? rate(diskWrite, prev.diskWrite) : 0,
      tempC: this.temperature(byName),
    };

    this.last = { ts: now, cpuIdle, cpuTotal, rx, tx, diskRead, diskWrite };
    return metrics;
  }

  private filesystems(byName: Map<string, ParsedSample[]>): HostFilesystem[] {
    const sizes = byName.get('node_filesystem_size_bytes') ?? [];
    const avail = byName.get('node_filesystem_avail_bytes') ?? [];
    const availByMount = new Map(avail.map((s) => [s.labels.mountpoint ?? '', s.value]));

    const out: HostFilesystem[] = [];
    for (const s of sizes) {
      const mount = s.labels.mountpoint ?? '';
      const fstype = s.labels.fstype ?? '';
      if (!mount || SKIP_MOUNT.test(mount) || SKIP_FSTYPE.has(fstype)) continue;
      const total = s.value;
      const free = availByMount.get(mount);
      if (total <= 0 || free === undefined) continue;
      const used = Math.max(0, total - free);
      out.push({ mount, totalBytes: total, usedBytes: used, usedPct: clampPct((used / total) * 100) });
    }
    return out.sort((a, b) => b.totalBytes - a.totalBytes);
  }

  private temperature(byName: Map<string, ParsedSample[]>): number | null {
    const candidates = [...(byName.get('node_hwmon_temp_celsius') ?? []), ...(byName.get('node_thermal_zone_temp') ?? [])];
    const values = candidates.map((s) => s.value).filter((v) => Number.isFinite(v) && v > 0 && v < 150);
    return values.length > 0 ? Math.max(...values) : null;
  }

  private async scrape(): Promise<string> {
    const headers: Record<string, string> = { Accept: 'text/plain' };
    if (this.username) {
      headers.Authorization = 'Basic ' + Buffer.from(`${this.username}:${this.password ?? ''}`).toString('base64');
    }
    const res = await fetch(this.url, { headers, signal: AbortSignal.timeout(this.timeoutMs) });
    if (!res.ok) throw new Error(`node_exporter returned HTTP ${res.status}`);
    return res.text();
  }
}

/** Parses the Prometheus text exposition format (samples only, no metadata). */
export function parsePrometheusText(text: string): ParsedSample[] {
  const out: ParsedSample[] = [];
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const braceStart = line.indexOf('{');
    let name: string;
    let labels: Record<string, string> = {};
    let rest: string;

    if (braceStart >= 0) {
      const braceEnd = line.lastIndexOf('}');
      if (braceEnd < braceStart) continue;
      name = line.slice(0, braceStart);
      labels = parseLabels(line.slice(braceStart + 1, braceEnd));
      rest = line.slice(braceEnd + 1).trim();
    } else {
      const sp = line.indexOf(' ');
      if (sp < 0) continue;
      name = line.slice(0, sp);
      rest = line.slice(sp + 1).trim();
    }

    const value = Number(rest.split(/\s+/)[0]);
    if (!Number.isFinite(value)) continue;
    out.push({ name, labels, value });
  }
  return out;
}

function parseLabels(raw: string): Record<string, string> {
  const labels: Record<string, string> = {};
  // Values may contain commas and escaped quotes, so scan rather than split.
  const rx = /([a-zA-Z_][a-zA-Z0-9_]*)="((?:[^"\\]|\\.)*)"/g;
  let m: RegExpExecArray | null;
  while ((m = rx.exec(raw)) !== null) {
    labels[m[1]!] = m[2]!.replace(/\\(["\\n])/g, (_s, c: string) => (c === 'n' ? '\n' : c));
  }
  return labels;
}

function clampPct(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.min(100, Math.max(0, v));
}

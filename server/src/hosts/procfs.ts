import { readFile, statfs, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { HostFilesystem, HostMetrics } from '../types.ts';

/**
 * Reads host metrics straight out of procfs/sysfs. Used for the machine
 * running NOC itself — mount /proc, /sys and / read-only into the container
 * and point the config at them.
 */

interface CpuSnapshot {
  idle: number;
  total: number;
}
interface CounterSnapshot {
  ts: number;
  rx: number;
  tx: number;
  read: number;
  write: number;
}

// Virtual/container interfaces would double-count real traffic.
const SKIP_IFACE = /^(lo|docker\d*|br-[0-9a-f]+|veth|virbr|tun|tap|wg\d*|cni|flannel|kube)/;
// Only count whole physical disks, not partitions or device-mapper layers.
const REAL_DISK = /^(sd[a-z]+|nvme\d+n\d+|mmcblk\d+|vd[a-z]+|hd[a-z]+|xvd[a-z]+)$/;
const SKIP_FSTYPE = new Set([
  'tmpfs', 'devtmpfs', 'sysfs', 'proc', 'cgroup', 'cgroup2', 'overlay', 'squashfs',
  'devpts', 'securityfs', 'pstore', 'debugfs', 'tracefs', 'fusectl', 'configfs',
  'ramfs', 'mqueue', 'hugetlbfs', 'binfmt_misc', 'autofs', 'nsfs', 'bpf', 'efivarfs',
  'iso9660', 'udf', 'fuse.snapfuse', 'fuse.portal',
]);

export class ProcfsCollector {
  private lastCpu: CpuSnapshot | null = null;
  private lastCounters: CounterSnapshot | null = null;

  constructor(
    private readonly procPath: string,
    private readonly sysPath: string,
    private readonly rootPath: string,
    private readonly extraFilesystems: string[] = [],
  ) {}

  async collect(): Promise<HostMetrics> {
    const now = Date.now();
    const [cpuPct, mem, load, uptimeSec, net, disk, filesystems, tempC] = await Promise.all([
      this.cpuPercent(),
      this.memory(),
      this.loadAvg(),
      this.uptime(),
      this.netCounters(),
      this.diskCounters(),
      this.filesystems(),
      this.temperature(),
    ]);

    const prev = this.lastCounters;
    const elapsed = prev ? (now - prev.ts) / 1000 : 0;
    const rate = (curr: number, before: number) => (elapsed > 0 ? Math.max(0, (curr - before) / elapsed) : 0);

    const metrics: HostMetrics = {
      ts: now,
      cpuPct,
      load,
      memTotalBytes: mem.total,
      memUsedBytes: mem.used,
      memPct: mem.total > 0 ? (mem.used / mem.total) * 100 : 0,
      swapTotalBytes: mem.swapTotal,
      swapUsedBytes: mem.swapUsed,
      uptimeSec,
      filesystems,
      netRxBytesPerSec: prev ? rate(net.rx, prev.rx) : 0,
      netTxBytesPerSec: prev ? rate(net.tx, prev.tx) : 0,
      diskReadBytesPerSec: prev ? rate(disk.read, prev.read) : 0,
      diskWriteBytesPerSec: prev ? rate(disk.write, prev.write) : 0,
      tempC,
    };

    this.lastCounters = { ts: now, rx: net.rx, tx: net.tx, read: disk.read, write: disk.write };
    return metrics;
  }

  private async cpuPercent(): Promise<number> {
    const text = await readFile(join(this.procPath, 'stat'), 'utf8');
    const line = text.split('\n').find((l) => l.startsWith('cpu '));
    if (!line) return 0;
    const fields = line.trim().split(/\s+/).slice(1).map(Number);
    const idle = (fields[3] ?? 0) + (fields[4] ?? 0); // idle + iowait
    const total = fields.reduce((a, b) => a + b, 0);

    const prev = this.lastCpu;
    this.lastCpu = { idle, total };
    if (!prev) return 0;

    const totalDelta = total - prev.total;
    const idleDelta = idle - prev.idle;
    if (totalDelta <= 0) return 0;
    return clampPct(((totalDelta - idleDelta) / totalDelta) * 100);
  }

  private async memory(): Promise<{ total: number; used: number; swapTotal: number; swapUsed: number }> {
    const text = await readFile(join(this.procPath, 'meminfo'), 'utf8');
    const values = new Map<string, number>();
    for (const line of text.split('\n')) {
      const [key, rest] = line.split(':');
      if (!key || !rest) continue;
      values.set(key.trim(), parseInt(rest.trim(), 10) * 1024);
    }
    const total = values.get('MemTotal') ?? 0;
    // MemAvailable is the honest figure — it accounts for reclaimable cache.
    const available = values.get('MemAvailable') ?? (values.get('MemFree') ?? 0) + (values.get('Cached') ?? 0);
    const swapTotal = values.get('SwapTotal') ?? 0;
    const swapFree = values.get('SwapFree') ?? 0;
    return { total, used: Math.max(0, total - available), swapTotal, swapUsed: Math.max(0, swapTotal - swapFree) };
  }

  private async loadAvg(): Promise<[number, number, number]> {
    try {
      const text = await readFile(join(this.procPath, 'loadavg'), 'utf8');
      const [a, b, c] = text.trim().split(/\s+/);
      return [Number(a) || 0, Number(b) || 0, Number(c) || 0];
    } catch {
      return [0, 0, 0];
    }
  }

  private async uptime(): Promise<number> {
    try {
      const text = await readFile(join(this.procPath, 'uptime'), 'utf8');
      return Math.floor(Number(text.trim().split(/\s+/)[0]) || 0);
    } catch {
      return 0;
    }
  }

  private async netCounters(): Promise<{ rx: number; tx: number }> {
    try {
      const text = await readFile(join(this.procPath, 'net/dev'), 'utf8');
      let rx = 0;
      let tx = 0;
      for (const line of text.split('\n').slice(2)) {
        const [namePart, rest] = line.split(':');
        if (!namePart || !rest) continue;
        const name = namePart.trim();
        if (SKIP_IFACE.test(name)) continue;
        const f = rest.trim().split(/\s+/).map(Number);
        rx += f[0] ?? 0;
        tx += f[8] ?? 0;
      }
      return { rx, tx };
    } catch {
      return { rx: 0, tx: 0 };
    }
  }

  private async diskCounters(): Promise<{ read: number; write: number }> {
    try {
      const text = await readFile(join(this.procPath, 'diskstats'), 'utf8');
      let read = 0;
      let write = 0;
      for (const line of text.split('\n')) {
        const f = line.trim().split(/\s+/);
        const name = f[2];
        if (!name || !REAL_DISK.test(name)) continue;
        read += (Number(f[5]) || 0) * 512; // sectors read
        write += (Number(f[9]) || 0) * 512; // sectors written
      }
      return { read, write };
    } catch {
      return { read: 0, write: 0 };
    }
  }

  private async filesystems(): Promise<HostFilesystem[]> {
    const mounts = await this.mountpoints();
    const out: HostFilesystem[] = [];
    // A filesystem usually appears under several mountpoints (bind mounts,
    // subvolumes). Keying by device keeps one row each — the shortest path,
    // since mountpoints() is ordered and the first hit wins.
    const seenDevice = new Set<string>();

    for (const { mount, path, device } of mounts) {
      if (device && seenDevice.has(device)) continue;
      try {
        const s = await statfs(path);
        const total = Number(s.blocks) * Number(s.bsize);
        // `bavail` excludes root-reserved blocks, matching what `df` reports.
        const free = Number(s.bavail) * Number(s.bsize);
        if (total <= 0) continue;
        const used = total - free;
        if (device) seenDevice.add(device);
        out.push({ mount, totalBytes: total, usedBytes: used, usedPct: clampPct((used / total) * 100) });
      } catch {
        /* mount vanished or is not readable from inside the container */
      }
    }
    return out.sort((a, b) => b.totalBytes - a.totalBytes);
  }

  /** Resolves which mountpoints to report, translating host paths into the container view. */
  private async mountpoints(): Promise<Array<{ mount: string; path: string; device: string }>> {
    const explicit = this.extraFilesystems.map((m) => ({ mount: m, path: this.translate(m), device: '' }));
    if (explicit.length > 0) return explicit;

    const found: Array<{ mount: string; path: string; device: string }> = [];
    try {
      const text = await this.readMountTable();
      const seen = new Set<string>();
      for (const line of text.split('\n')) {
        const [deviceRaw, mountRaw, fstype, options] = line.split(/\s+/);
        if (!deviceRaw || !mountRaw || !fstype) continue;
        if (SKIP_FSTYPE.has(fstype)) continue;
        // Read-only mounts (ISOs, cloud-init images, snap loopbacks) sit at 100%
        // permanently. Reporting them means a standing, unactionable disk alert.
        if (options?.split(',').includes('ro')) continue;
        const mount = mountRaw.replace(/\\040/g, ' ');
        if (mount.startsWith('/proc') || mount.startsWith('/sys') || mount.startsWith('/dev')) continue;
        if (mount.startsWith('/var/lib/docker')) continue;
        if (seen.has(mount)) continue;
        seen.add(mount);
        found.push({ mount, path: this.translate(mount), device: deviceRaw });
      }
    } catch {
      /* fall through to root-only */
    }
    // Shortest paths first, so "/" wins over "/etc/hosts" when they share a device.
    found.sort((a, b) => a.mount.length - b.mount.length);
    return found.length > 0 ? found : [{ mount: '/', path: this.rootPath, device: '' }];
  }

  /**
   * `/proc/mounts` is a symlink to `/proc/self/mounts`, so reading it through a
   * bind-mounted host /proc still yields the *container's* mount namespace —
   * which is how Docker's injected /etc/hosts and /etc/resolv.conf end up
   * looking like host filesystems. PID 1's table is the host's real one.
   */
  private async readMountTable(): Promise<string> {
    try {
      return await readFile(join(this.procPath, '1', 'mounts'), 'utf8');
    } catch {
      return readFile(join(this.procPath, 'mounts'), 'utf8');
    }
  }

  private translate(mount: string): string {
    if (this.rootPath === '/' || this.rootPath === '') return mount;
    return mount === '/' ? this.rootPath : join(this.rootPath, mount);
  }

  private async temperature(): Promise<number | null> {
    try {
      const base = join(this.sysPath, 'class/thermal');
      const zones = (await readdir(base)).filter((d) => d.startsWith('thermal_zone'));
      let max: number | null = null;
      for (const zone of zones) {
        try {
          const raw = await readFile(join(base, zone, 'temp'), 'utf8');
          const milli = Number(raw.trim());
          if (!Number.isFinite(milli) || milli <= 0) continue;
          const celsius = milli / 1000;
          if (celsius > 150) continue; // implausible — wrong scale on some SoCs
          max = max === null ? celsius : Math.max(max, celsius);
        } catch {
          /* zone not readable */
        }
      }
      return max;
    } catch {
      return null;
    }
  }
}

function clampPct(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.min(100, Math.max(0, v));
}

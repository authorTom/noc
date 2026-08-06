import { useEffect, useMemo, useState, type ReactNode } from 'react';
import clsx from 'clsx';
import { Cpu, HardDrive, MemoryStick, Network, Server, Thermometer } from 'lucide-react';
import { api } from '../api/client';
import { ChartLegend, TimeSeriesChart, type ChartSeries } from '../components/charts';
import { Card, EmptyState, Meter, Select, StatusBadge } from '../components/ui';
import { useDocumentTitle } from '../lib/router';
import { formatBytes, formatDuration, formatPercent, formatRate } from '../lib/format';
import { hostStatus, usageTone } from '../lib/status';
import type { DockerHostState, SeriesResponse } from '../api/types';
import type { LiveData } from '../hooks/useLive';

const RANGES = ['15m', '1h', '6h', '24h', '7d', '30d'] as const;

export function Hosts({ live }: { live: LiveData }): ReactNode {
  useDocumentTitle('Hosts');
  const [range, setRange] = useState<string>('1h');

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Hosts</h1>
          <p className="muted mt-0.5 text-xs">
            {live.hosts.filter((h) => h.status === 'online').length} of {live.hosts.length} online
          </p>
        </div>
        <Select value={range} onChange={(e) => setRange(e.target.value)} aria-label="Time range">
          {RANGES.map((r) => (
            <option key={r} value={r}>
              Last {r}
            </option>
          ))}
        </Select>
      </header>

      {live.hosts.length === 0 ? (
        <Card>
          <EmptyState
            icon={Server}
            title="No Docker hosts configured"
            description="Add entries under dockerHosts in config/noc.yml, then restart NOC."
          />
        </Card>
      ) : (
        <div className="space-y-4">
          {live.hosts.map((h) => (
            <HostPanel key={h.id} host={h} range={range} lastUpdate={live.lastUpdate} />
          ))}
        </div>
      )}
    </div>
  );
}

function HostPanel({
  host,
  range,
  lastUpdate,
}: {
  host: DockerHostState;
  range: string;
  lastUpdate: number | null;
}): ReactNode {
  const [series, setSeries] = useState<SeriesResponse | null>(null);
  const view = hostStatus(host.status);
  const m = host.metrics;

  useEffect(() => {
    let cancelled = false;
    void api
      .series('host', host.id, ['cpu_pct', 'mem_pct', 'net_rx_rate', 'net_tx_rate'], range)
      .then((r) => {
        if (!cancelled) setSeries(r);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [host.id, range, lastUpdate]);

  const cpuMem: ChartSeries[] = useMemo(
    () => [
      { key: 'cpu_pct', label: 'CPU', points: series?.series.cpu_pct ?? [], format: (v) => `${v.toFixed(1)}%` },
      { key: 'mem_pct', label: 'Memory', points: series?.series.mem_pct ?? [], format: (v) => `${v.toFixed(1)}%` },
    ],
    [series],
  );

  const net: ChartSeries[] = useMemo(
    () => [
      { key: 'net_rx_rate', label: 'Received', points: series?.series.net_rx_rate ?? [], format: (v) => formatRate(v) },
      { key: 'net_tx_rate', label: 'Sent', points: series?.series.net_tx_rate ?? [], format: (v) => formatRate(v) },
    ],
    [series],
  );

  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-base font-semibold tracking-tight">
            <Server size={16} className="subtle" aria-hidden />
            {host.name}
            <StatusBadge tone={view.tone} label={view.label} pulse={host.status === 'online'} />
          </h2>
          {host.info && (
            <p className="muted mt-1 text-xs">
              {host.info.hostname} · Docker {host.info.dockerVersion} · {host.info.os} · {host.info.arch} ·{' '}
              {host.info.cpus} cores · {formatBytes(host.info.memTotal)} RAM
            </p>
          )}
          {host.status === 'offline' && host.error && (
            <p className="mt-1.5 text-xs text-[var(--color-crit)]">{host.error}</p>
          )}
        </div>
        {host.info && (
          <div className="flex gap-4 text-right text-xs">
            <div>
              <p className="subtle text-[10px] uppercase tracking-wide">Running</p>
              <p className="font-mono text-sm font-semibold tabular-nums">{host.info.containersRunning}</p>
            </div>
            <div>
              <p className="subtle text-[10px] uppercase tracking-wide">Stopped</p>
              <p className="font-mono text-sm font-semibold tabular-nums">{host.info.containersStopped}</p>
            </div>
            <div>
              <p className="subtle text-[10px] uppercase tracking-wide">Images</p>
              <p className="font-mono text-sm font-semibold tabular-nums">{host.info.images}</p>
            </div>
          </div>
        )}
      </div>

      {!m ? (
        <p className="subtle mt-4 rounded-lg border border-dashed p-3 text-xs">
          No host metrics for this machine. Set <code className="font-mono">metrics.provider</code> to{' '}
          <code className="font-mono">procfs</code> (the machine running NOC) or{' '}
          <code className="font-mono">node-exporter</code> (any remote machine) in <code className="font-mono">noc.yml</code>.
        </p>
      ) : (
        <>
          <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <MetricTile
              icon={Cpu}
              label="CPU"
              value={formatPercent(m.cpuPct, 1)}
              pct={m.cpuPct}
              sub={`load ${m.load.map((l) => l.toFixed(2)).join(' / ')}`}
            />
            <MetricTile
              icon={MemoryStick}
              label="Memory"
              value={formatPercent(m.memPct, 1)}
              pct={m.memPct}
              sub={`${formatBytes(m.memUsedBytes)} of ${formatBytes(m.memTotalBytes)}`}
            />
            <MetricTile
              icon={Network}
              label="Network"
              value={`↓${formatRate(m.netRxBytesPerSec)}`}
              pct={null}
              sub={`↑${formatRate(m.netTxBytesPerSec)}`}
            />
            <MetricTile
              icon={Thermometer}
              label={m.tempC !== null ? 'Temperature' : 'Uptime'}
              value={m.tempC !== null ? `${m.tempC.toFixed(1)}°C` : formatDuration(m.uptimeSec)}
              pct={null}
              sub={m.tempC !== null ? `up ${formatDuration(m.uptimeSec)}` : `swap ${formatBytes(m.swapUsedBytes)}`}
            />
          </div>

          {m.filesystems.length > 0 && (
            <div className="mt-4">
              <h3 className="muted mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide">
                <HardDrive size={12} aria-hidden /> Filesystems
              </h3>
              <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
                {m.filesystems.map((fs) => (
                  <div key={fs.mount} className="rounded-lg border p-2.5">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="truncate font-mono text-xs">{fs.mount}</span>
                      <span
                        className={clsx(
                          'shrink-0 font-mono text-xs font-medium tabular-nums',
                          usageTone(fs.usedPct, 80, 90) === 'crit' && 'text-[var(--color-crit)]',
                          usageTone(fs.usedPct, 80, 90) === 'warn' && 'text-[var(--color-warn)]',
                        )}
                      >
                        {formatPercent(fs.usedPct)}
                      </span>
                    </div>
                    <Meter value={fs.usedPct} warnAt={80} critAt={90} className="mt-1.5" label={fs.mount} />
                    <p className="subtle mt-1 text-[10px] tabular-nums">
                      {formatBytes(fs.usedBytes)} used · {formatBytes(fs.totalBytes - fs.usedBytes)} free of{' '}
                      {formatBytes(fs.totalBytes)}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="mt-4 grid gap-4 xl:grid-cols-2">
            <div>
              <h3 className="muted mb-1.5 text-[11px] font-semibold uppercase tracking-wide">CPU and memory</h3>
              <ChartLegend series={cpuMem} />
              <div className="mt-1.5">
                <TimeSeriesChart series={cpuMem} yDomain={[0, 100]} yTickFormat={(v) => `${v}%`} height={180} />
              </div>
            </div>
            <div>
              <h3 className="muted mb-1.5 text-[11px] font-semibold uppercase tracking-wide">Network throughput</h3>
              <ChartLegend series={net} />
              <div className="mt-1.5">
                <TimeSeriesChart series={net} yTickFormat={(v) => formatBytes(v, 0)} height={180} />
              </div>
            </div>
          </div>
        </>
      )}
    </Card>
  );
}

function MetricTile({
  icon: Icon,
  label,
  value,
  pct,
  sub,
}: {
  icon: typeof Cpu;
  label: string;
  value: string;
  pct: number | null;
  sub: string;
}): ReactNode {
  const tone = usageTone(pct);
  return (
    <div className="rounded-lg border p-3">
      <p className="subtle flex items-center gap-1.5 text-[10px] uppercase tracking-wide">
        <Icon size={11} aria-hidden />
        {label}
      </p>
      <p
        className={clsx(
          'mt-1 font-mono text-lg font-semibold tabular-nums tracking-tight',
          pct !== null && tone === 'crit' && 'text-[var(--color-crit)]',
          pct !== null && tone === 'warn' && 'text-[var(--color-warn)]',
        )}
      >
        {value}
      </p>
      {pct !== null && <Meter value={pct} className="mt-1.5" label={label} />}
      <p className="subtle mt-1 truncate text-[10px] tabular-nums">{sub}</p>
    </div>
  );
}

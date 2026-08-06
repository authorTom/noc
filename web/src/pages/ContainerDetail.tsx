import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowLeft,
  Boxes,
  Copy,
  Network,
  RefreshCw,
  ScrollText,
  Tag,
} from 'lucide-react';
import { api } from '../api/client';
import { ChartLegend, TimeSeriesChart, type ChartSeries } from '../components/charts';
import { ContainerControls } from './Containers';
import { Button, Card, CardHeader, EmptyState, Select, StatusBadge, useToast } from '../components/ui';
import { Link, useDocumentTitle } from '../lib/router';
import { formatBytes, formatDateTime, formatPercent, formatRate, formatRelative } from '../lib/format';
import { containerStatus } from '../lib/status';
import type { SeriesResponse } from '../api/types';
import type { LiveData } from '../hooks/useLive';

const RANGES = ['15m', '1h', '6h', '24h', '7d', '30d'] as const;

export function ContainerDetail({
  live,
  hostId,
  name,
  readOnly,
}: {
  live: LiveData;
  hostId: string;
  name: string;
  readOnly: boolean;
}): ReactNode {
  useDocumentTitle(name);
  const toast = useToast();
  const container = live.containers.find((c) => c.hostId === hostId && c.name === name);

  const [range, setRange] = useState<string>('1h');
  const [series, setSeries] = useState<SeriesResponse | null>(null);
  const [logs, setLogs] = useState<string>('');
  const [logsLoading, setLogsLoading] = useState(false);
  const [tail, setTail] = useState(200);
  const logRef = useRef<HTMLPreElement>(null);

  const entityId = `${hostId}/${name}`;

  useEffect(() => {
    let cancelled = false;
    void api
      .series('container', entityId, ['cpu_pct_host', 'mem_pct', 'net_rx_rate', 'net_tx_rate'], range)
      .then((r) => {
        if (!cancelled) setSeries(r);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [entityId, range, live.lastUpdate]);

  const loadLogs = useCallback(async () => {
    setLogsLoading(true);
    try {
      const res = await api.containerLogs(hostId, name, tail);
      setLogs(res.logs);
      // Jump to the newest lines, which is what you want when opening logs.
      requestAnimationFrame(() => {
        if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
      });
    } catch (err) {
      toast((err as Error).message, 'crit');
    } finally {
      setLogsLoading(false);
    }
  }, [hostId, name, tail, toast]);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  const cpuMem: ChartSeries[] = useMemo(
    () => [
      {
        key: 'cpu_pct_host',
        label: 'CPU (% of host)',
        points: series?.series.cpu_pct_host ?? [],
        format: (v) => `${v.toFixed(1)}%`,
      },
      {
        key: 'mem_pct',
        label: 'Memory (% of limit)',
        points: series?.series.mem_pct ?? [],
        format: (v) => `${v.toFixed(1)}%`,
      },
    ],
    [series],
  );

  const network: ChartSeries[] = useMemo(
    () => [
      { key: 'net_rx_rate', label: 'Received', points: series?.series.net_rx_rate ?? [], format: (v) => formatRate(v) },
      { key: 'net_tx_rate', label: 'Sent', points: series?.series.net_tx_rate ?? [], format: (v) => formatRate(v) },
    ],
    [series],
  );

  if (!container) {
    return (
      <Card>
        <EmptyState
          icon={Boxes}
          title="Container not found"
          description={`No container named "${name}" on host "${hostId}". It may have been removed or renamed.`}
          action={
            <Link to="/containers">
              <Button icon={ArrowLeft}>Back to containers</Button>
            </Link>
          }
        />
      </Card>
    );
  }

  const view = containerStatus(container);
  const stats = container.stats;

  return (
    <div className="space-y-4">
      <div>
        <Link to="/containers" className="muted mb-2 inline-flex items-center gap-1 text-xs hover:text-[var(--fg)]">
          <ArrowLeft size={13} aria-hidden /> Containers
        </Link>

        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="truncate text-xl font-semibold tracking-tight">{container.name}</h1>
              <StatusBadge tone={view.tone} label={view.label} pulse={view.tone === 'crit'} />
            </div>
            <p className="muted mt-1 truncate text-xs">
              {container.image} · {container.hostName} · <span className="font-mono">{container.shortId}</span>
            </p>
          </div>
          {!readOnly && <ContainerControls container={container} onAction={() => void live.refresh()} size="md" />}
        </header>
      </div>

      {/* Current values, printed rather than only drawn. */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="CPU (% of host)" value={formatPercent(stats?.cpuPctHost, 1)} sub={`${formatPercent(stats?.cpuPct, 0)} of one core`} />
        <Stat
          label="Memory"
          value={formatBytes(stats?.memUsedBytes)}
          sub={stats && stats.memLimitBytes > 0 ? `${formatPercent(stats.memPct)} of ${formatBytes(stats.memLimitBytes)}` : 'no limit set'}
        />
        <Stat
          label="Network"
          value={`↓${formatRate(stats?.netRxBytesPerSec)}`}
          sub={`↑${formatRate(stats?.netTxBytesPerSec)} · ${formatBytes(stats?.netRxBytes)} total in`}
        />
        <Stat
          label="Restarts"
          value={String(container.restartCount)}
          sub={container.startedAt ? `started ${formatRelative(container.startedAt)}` : container.status}
        />
      </div>

      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold tracking-tight">Resource history</h2>
        <Select value={range} onChange={(e) => setRange(e.target.value)} aria-label="Time range">
          {RANGES.map((r) => (
            <option key={r} value={r}>
              Last {r}
            </option>
          ))}
        </Select>
      </div>

      {/* Two measures of different scale get two charts, never two y-axes. */}
      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader title="CPU and memory" subtitle="Both as percentages, so one axis is honest" />
          <ChartLegend series={cpuMem} />
          <div className="mt-2">
            <TimeSeriesChart series={cpuMem} yDomain={[0, 100]} yTickFormat={(v) => `${v}%`} height={220} />
          </div>
        </Card>

        <Card>
          <CardHeader title="Network throughput" icon={Network} />
          <ChartLegend series={network} />
          <div className="mt-2">
            <TimeSeriesChart series={network} yTickFormat={(v) => formatBytes(v, 0)} height={220} />
          </div>
        </Card>
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2" padded={false}>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
            <h2 className="flex items-center gap-2 text-sm font-semibold tracking-tight">
              <ScrollText size={15} className="subtle" aria-hidden />
              Logs
            </h2>
            <div className="flex items-center gap-2">
              <Select value={tail} onChange={(e) => setTail(Number(e.target.value))} aria-label="Number of log lines">
                {[100, 200, 500, 1000, 2000].map((n) => (
                  <option key={n} value={n}>
                    Last {n} lines
                  </option>
                ))}
              </Select>
              <Button size="sm" icon={RefreshCw} loading={logsLoading} onClick={() => void loadLogs()}>
                Refresh
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon={Copy}
                onClick={() => {
                  void navigator.clipboard.writeText(logs).then(
                    () => toast('Logs copied', 'ok'),
                    () => toast('Could not copy to clipboard', 'crit'),
                  );
                }}
                aria-label="Copy logs"
              />
            </div>
          </div>
          <pre
            ref={logRef}
            className="max-h-[26rem] overflow-auto bg-[var(--bg)] px-4 py-3 font-mono text-[11px] leading-relaxed"
          >
            {logs || (logsLoading ? 'Loading…' : 'No log output.')}
          </pre>
        </Card>

        <Card>
          <CardHeader title="Details" icon={Tag} />
          <dl className="space-y-2 text-xs">
            <Detail label="Container ID" value={container.id.slice(0, 24)} mono />
            <Detail label="Image" value={container.image} mono />
            <Detail label="State" value={container.status} />
            <Detail label="Restart policy" value={container.restartPolicy} />
            <Detail label="Health" value={container.health === 'none' ? 'no healthcheck' : container.health} />
            <Detail label="Created" value={formatDateTime(container.createdAt)} />
            {container.startedAt && <Detail label="Started" value={formatDateTime(container.startedAt)} />}
            {container.finishedAt && <Detail label="Finished" value={formatDateTime(container.finishedAt)} />}
            {container.exitCode !== null && container.state !== 'running' && (
              <Detail label="Exit code" value={String(container.exitCode)} />
            )}
            {container.composeProject && <Detail label="Compose project" value={container.composeProject} />}
            {container.composeService && <Detail label="Compose service" value={container.composeService} />}
            <Detail label="Networks" value={container.networks.join(', ') || 'none'} />
            <Detail label="PIDs" value={stats ? String(stats.pids) : '—'} />
          </dl>

          {container.ports.length > 0 && (
            <>
              <h3 className="muted mb-1.5 mt-4 text-[11px] font-semibold uppercase tracking-wide">Ports</h3>
              <ul className="space-y-1 font-mono text-[11px]">
                {container.ports.map((p, i) => (
                  <li key={i} className="flex items-center justify-between gap-2">
                    <span>
                      {p.publicPort ? `${p.ip && p.ip !== '0.0.0.0' ? p.ip : 'host'}:${p.publicPort} → ` : ''}
                      {p.privatePort}/{p.type}
                    </span>
                    {p.publicPort && <span className="subtle">published</span>}
                  </li>
                ))}
              </ul>
            </>
          )}
        </Card>
      </div>
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }): ReactNode {
  return (
    <div className="card p-3.5">
      <p className="muted text-xs font-medium">{label}</p>
      <p className="mt-1.5 font-mono text-xl font-semibold tabular-nums tracking-tight">{value}</p>
      {sub && <p className="subtle mt-0.5 truncate text-[11px]">{sub}</p>}
    </div>
  );
}

function Detail({ label, value, mono = false }: { label: string; value: string; mono?: boolean }): ReactNode {
  return (
    <div className="flex items-start justify-between gap-3">
      <dt className="muted shrink-0">{label}</dt>
      <dd className={`min-w-0 break-all text-right ${mono ? 'font-mono text-[11px]' : ''}`}>{value}</dd>
    </div>
  );
}

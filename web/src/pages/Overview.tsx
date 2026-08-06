import { useMemo, type ReactNode } from 'react';
import clsx from 'clsx';
import {
  Activity,
  BellRing,
  Boxes,
  ChevronRight,
  Cpu,
  HardDrive,
  MemoryStick,
  Radio,
  Server,
  ShieldCheck,
} from 'lucide-react';
import { AlertCard } from '../components/AlertCard';
import { Card, CardHeader, EmptyState, Meter, StatusBadge, StatusDot, type StatusTone } from '../components/ui';
import { Link, useDocumentTitle } from '../lib/router';
import { formatDuration, formatPercent, formatRate, formatRelative } from '../lib/format';
import { checkStatus, containerStatus, eventLabel, eventTone, fleetStatus, hostStatus, usageTone } from '../lib/status';
import type { LiveData } from '../hooks/useLive';

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

export function Overview({ live }: { live: LiveData }): ReactNode {
  useDocumentTitle('Overview');
  const { hosts, containers, checks, alerts, events } = live;

  const stats = useMemo(() => {
    const running = containers.filter((c) => c.state === 'running');
    const unhealthy = containers.filter((c) => c.health === 'unhealthy');
    const stopped = containers.filter((c) => c.state === 'exited' || c.state === 'dead');
    const checksUp = checks.filter((c) => c.status === 'up').length;
    const checksDown = checks.filter((c) => c.status === 'down').length;
    const hostsOnline = hosts.filter((h) => h.status === 'online').length;

    return {
      running: running.length,
      unhealthy: unhealthy.length,
      stopped: stopped.length,
      total: containers.length,
      checksUp,
      checksDown,
      checksTotal: checks.length,
      hostsOnline,
      hostsTotal: hosts.length,
    };
  }, [hosts, containers, checks]);

  const fleet = fleetStatus(hosts, alerts);

  // Highest-CPU running containers — the usual first question during an incident.
  const topCpu = useMemo(
    () =>
      containers
        .filter((c) => c.state === 'running' && c.stats)
        .sort((a, b) => (b.stats?.cpuPctHost ?? 0) - (a.stats?.cpuPctHost ?? 0))
        .slice(0, 6),
    [containers],
  );

  const attention = useMemo(
    () =>
      containers
        .filter((c) => c.health === 'unhealthy' || c.state === 'dead' || (c.state === 'exited' && c.exitCode !== 0))
        .slice(0, 6),
    [containers],
  );

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Overview</h1>
          <p className="muted mt-0.5 text-xs">
            {plural(stats.hostsTotal, 'host')} · {plural(stats.total, 'container')} ·{' '}
            {plural(stats.checksTotal, 'check')}
          </p>
        </div>
        <StatusBadge tone={fleet.tone} label={fleet.label} pulse={fleet.tone === 'crit'} className="text-sm" />
      </header>

      {/* Headline tiles: the four numbers worth glancing at. */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile
          icon={Boxes}
          label="Containers running"
          value={`${stats.running}`}
          sub={`of ${stats.total}`}
          tone={stats.unhealthy > 0 ? 'crit' : 'ok'}
          note={stats.unhealthy > 0 ? `${stats.unhealthy} unhealthy` : stats.stopped > 0 ? `${stats.stopped} stopped` : undefined}
          to="/containers"
        />
        <StatTile
          icon={Server}
          label="Docker hosts"
          value={`${stats.hostsOnline}`}
          sub={`of ${stats.hostsTotal}`}
          tone={stats.hostsOnline < stats.hostsTotal ? 'crit' : 'ok'}
          note={stats.hostsOnline < stats.hostsTotal ? `${stats.hostsTotal - stats.hostsOnline} unreachable` : undefined}
          to="/hosts"
        />
        <StatTile
          icon={Radio}
          label="Checks passing"
          value={`${stats.checksUp}`}
          sub={`of ${stats.checksTotal}`}
          tone={stats.checksDown > 0 ? 'crit' : 'ok'}
          note={stats.checksDown > 0 ? `${stats.checksDown} down` : undefined}
          to="/checks"
        />
        <StatTile
          icon={BellRing}
          label="Active alerts"
          value={`${alerts.length}`}
          tone={alerts.some((a) => a.severity === 'critical') ? 'crit' : alerts.length > 0 ? 'warn' : 'ok'}
          note={alerts.length === 0 ? 'All clear' : `${alerts.filter((a) => a.severity === 'critical').length} critical`}
          to="/alerts"
        />
      </div>

      {alerts.length > 0 && (
        <section>
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-sm font-semibold tracking-tight">Active alerts</h2>
            <Link to="/alerts" className="muted flex items-center gap-0.5 text-xs hover:text-[var(--fg)]">
              View all <ChevronRight size={13} aria-hidden />
            </Link>
          </div>
          <div className="space-y-2">
            {alerts.slice(0, 4).map((a) => (
              <AlertCard key={a.fingerprint} alert={a} onChanged={() => void live.refresh()} compact />
            ))}
          </div>
        </section>
      )}

      <div className="grid items-start gap-4 xl:grid-cols-3">
        {/* Hosts */}
        <Card className="xl:col-span-2">
          <CardHeader
            title="Hosts"
            icon={Server}
            action={
              <Link to="/hosts" className="muted flex items-center gap-0.5 text-xs hover:text-[var(--fg)]">
                Details <ChevronRight size={13} aria-hidden />
              </Link>
            }
          />
          {hosts.length === 0 ? (
            <EmptyState icon={Server} title="No Docker hosts configured" description="Add one under dockerHosts in noc.yml." />
          ) : (
            <div className="space-y-3">
              {hosts.map((h) => {
                const view = hostStatus(h.status);
                const m = h.metrics;
                return (
                  <div key={h.id} className="rounded-lg border p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <StatusDot tone={view.tone} pulse={h.status === 'online'} />
                        <span className="truncate text-sm font-medium">{h.name}</span>
                        {h.info && <span className="subtle truncate text-xs">{h.info.hostname}</span>}
                      </div>
                      <div className="subtle flex items-center gap-3 text-xs">
                        {h.info && <span>{h.info.containersRunning} running</span>}
                        {m && <span>up {formatDuration(m.uptimeSec)}</span>}
                        <StatusBadge tone={view.tone} label={view.label} />
                      </div>
                    </div>

                    {h.status === 'offline' && h.error && (
                      <p className="mt-2 text-xs text-[var(--color-crit)]">{h.error}</p>
                    )}

                    {m ? (
                      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
                        <MiniMetric icon={Cpu} label="CPU" value={formatPercent(m.cpuPct)} pct={m.cpuPct} />
                        <MiniMetric icon={MemoryStick} label="Memory" value={formatPercent(m.memPct)} pct={m.memPct} />
                        <MiniMetric
                          icon={HardDrive}
                          label="Disk"
                          value={formatPercent(Math.max(0, ...m.filesystems.map((f) => f.usedPct)))}
                          pct={Math.max(0, ...m.filesystems.map((f) => f.usedPct))}
                        />
                        <div>
                          <p className="subtle text-[10px] uppercase tracking-wide">Network</p>
                          <p className="mt-0.5 font-mono text-xs tabular-nums">
                            ↓{formatRate(m.netRxBytesPerSec)}
                          </p>
                          <p className="subtle font-mono text-[10px] tabular-nums">↑{formatRate(m.netTxBytesPerSec)}</p>
                        </div>
                      </div>
                    ) : (
                      h.status === 'online' && (
                        <p className="subtle mt-2 text-xs">
                          No host metrics — set a <code className="font-mono">metrics</code> provider for this host.
                        </p>
                      )
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </Card>

        {/* Recent activity */}
        <Card>
          <CardHeader
            title="Recent activity"
            icon={Activity}
            action={
              <Link to="/events" className="muted flex items-center gap-0.5 text-xs hover:text-[var(--fg)]">
                All <ChevronRight size={13} aria-hidden />
              </Link>
            }
          />
          {events.length === 0 ? (
            <EmptyState icon={Activity} title="Nothing has happened yet" description="Docker lifecycle events appear here as they occur." />
          ) : (
            <ol className="space-y-2">
              {events.slice(0, 12).map((e, i) => (
                <li key={`${e.ts}-${i}`} className="flex items-start gap-2 text-xs">
                  <StatusDot tone={eventTone(e.action)} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate">
                      <span className="font-medium">{e.entityLabel ?? 'system'}</span>{' '}
                      <span className="muted">{eventLabel(e.action).toLowerCase()}</span>
                    </p>
                    {e.detail && <p className="subtle truncate text-[11px]">{e.detail}</p>}
                  </div>
                  <span className="subtle shrink-0 tabular-nums">{formatRelative(e.ts)}</span>
                </li>
              ))}
            </ol>
          )}
        </Card>
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-2">
        {/* Busiest containers */}
        <Card>
          <CardHeader title="Busiest containers" subtitle="CPU as a share of the whole host" icon={Cpu} />
          {topCpu.length === 0 ? (
            <EmptyState icon={Boxes} title="No running containers" />
          ) : (
            <ul className="space-y-2.5">
              {topCpu.map((c) => (
                <li key={`${c.hostId}-${c.id}`}>
                  <Link
                    to={`/containers/${encodeURIComponent(c.hostId)}/${encodeURIComponent(c.name)}`}
                    className="flex items-center gap-3 rounded-lg px-1 py-0.5 hover:bg-[var(--card-hover)]"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-medium">{c.name}</span>
                      <span className="subtle block truncate text-[10px]">{c.hostName}</span>
                    </span>
                    <span className="w-24 shrink-0">
                      <Meter value={c.stats?.cpuPctHost ?? 0} label={`${c.name} CPU`} />
                    </span>
                    <span className="w-14 shrink-0 text-right font-mono text-xs tabular-nums">
                      {formatPercent(c.stats?.cpuPctHost, 1)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        {/* Needs attention */}
        <Card>
          <CardHeader title="Needs attention" subtitle="Unhealthy, dead, or crash-exited" icon={ShieldCheck} />
          {attention.length === 0 ? (
            <EmptyState icon={ShieldCheck} title="Everything looks healthy" description="No containers are unhealthy or crash-exited." />
          ) : (
            <ul className="space-y-2">
              {attention.map((c) => {
                const view = containerStatus(c);
                return (
                  <li key={`${c.hostId}-${c.id}`}>
                    <Link
                      to={`/containers/${encodeURIComponent(c.hostId)}/${encodeURIComponent(c.name)}`}
                      className="flex items-center justify-between gap-2 rounded-lg px-1 py-1 hover:bg-[var(--card-hover)]"
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-xs font-medium">{c.name}</span>
                        <span className="subtle block truncate text-[10px]">
                          {c.hostName} · {c.status}
                        </span>
                      </span>
                      <StatusBadge tone={view.tone} label={view.label} />
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      </div>

      {/* Uptime strip for every check */}
      {checks.length > 0 && (
        <Card>
          <CardHeader
            title="Service checks"
            icon={Radio}
            action={
              <Link to="/checks" className="muted flex items-center gap-0.5 text-xs hover:text-[var(--fg)]">
                Details <ChevronRight size={13} aria-hidden />
              </Link>
            }
          />
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {checks.map((c) => {
              const view = checkStatus(c.status);
              return (
                <div key={c.id} className="flex items-center gap-2.5 rounded-lg border p-2.5">
                  <StatusDot tone={view.tone} pulse={c.status === 'up'} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-medium">{c.name}</span>
                    <span className="subtle block truncate text-[10px]">{c.target}</span>
                  </span>
                  <span className="shrink-0 text-right">
                    <span className="block font-mono text-xs tabular-nums">
                      {c.latencyMs === null ? '—' : `${Math.round(c.latencyMs)}ms`}
                    </span>
                    <span className="subtle block text-[10px] tabular-nums">
                      {c.uptime24h === null ? '—' : `${c.uptime24h.toFixed(1)}% 24h`}
                    </span>
                  </span>
                </div>
              );
            })}
          </div>
        </Card>
      )}
    </div>
  );
}

function StatTile({
  icon: Icon,
  label,
  value,
  sub,
  note,
  tone,
  to,
}: {
  icon: typeof Boxes;
  label: string;
  value: string;
  sub?: string;
  note?: string;
  tone: StatusTone;
  to: string;
}): ReactNode {
  return (
    <Link to={to} className="card block p-3.5 transition hover:bg-[var(--card-hover)]">
      <div className="flex items-center justify-between">
        <span className="muted text-xs font-medium">{label}</span>
        <Icon size={15} className="subtle" aria-hidden />
      </div>
      <div className="mt-2 flex items-baseline gap-1.5">
        {/* Hero number: the figure is the value, not the decoration. */}
        <span className="text-2xl font-semibold tabular-nums tracking-tight">{value}</span>
        {sub && <span className="subtle text-xs tabular-nums">{sub}</span>}
      </div>
      {note && (
        <p
          className={clsx(
            'mt-1 text-[11px] font-medium',
            tone === 'crit' && 'text-[var(--color-crit)]',
            tone === 'warn' && 'text-[var(--color-warn)]',
            tone === 'ok' && 'muted',
          )}
        >
          {note}
        </p>
      )}
    </Link>
  );
}

function MiniMetric({
  icon: Icon,
  label,
  value,
  pct,
}: {
  icon: typeof Cpu;
  label: string;
  value: string;
  pct: number;
}): ReactNode {
  const tone = usageTone(pct);
  return (
    <div>
      <p className="subtle flex items-center gap-1 text-[10px] uppercase tracking-wide">
        <Icon size={10} aria-hidden />
        {label}
      </p>
      <p
        className={clsx(
          'mt-0.5 font-mono text-xs font-medium tabular-nums',
          tone === 'crit' && 'text-[var(--color-crit)]',
          tone === 'warn' && 'text-[var(--color-warn)]',
        )}
      >
        {value}
      </p>
      <Meter value={pct} className="mt-1" label={label} />
    </div>
  );
}

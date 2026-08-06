import { useMemo, useState, type ReactNode } from 'react';
import clsx from 'clsx';
import {
  Boxes,
  LayoutGrid,
  List,
  Pause,
  Play,
  RotateCw,
  Search,
  Square,
} from 'lucide-react';
import { api } from '../api/client';
import { Button, Card, EmptyState, Input, Meter, Select, StatusBadge, useToast } from '../components/ui';
import { Link, useDocumentTitle } from '../lib/router';
import { formatBytes, formatPercent, formatRate, formatRelative, shortImage } from '../lib/format';
import { containerStatus } from '../lib/status';
import type { ContainerSummary } from '../api/types';
import type { LiveData } from '../hooks/useLive';

type StateFilter = 'all' | 'running' | 'stopped' | 'unhealthy';
type ViewMode = 'grid' | 'table';

export function Containers({ live, readOnly }: { live: LiveData; readOnly: boolean }): ReactNode {
  useDocumentTitle('Containers');
  const [query, setQuery] = useState('');
  const [stateFilter, setStateFilter] = useState<StateFilter>('all');
  const [hostFilter, setHostFilter] = useState('all');
  const [view, setView] = useState<ViewMode>('grid');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return live.containers.filter((c) => {
      if (hostFilter !== 'all' && c.hostId !== hostFilter) return false;

      if (stateFilter === 'running' && c.state !== 'running') return false;
      if (stateFilter === 'stopped' && c.state === 'running') return false;
      if (stateFilter === 'unhealthy' && c.health !== 'unhealthy' && c.state !== 'dead') return false;

      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.image.toLowerCase().includes(q) ||
        (c.composeProject ?? '').toLowerCase().includes(q) ||
        c.shortId.includes(q)
      );
    });
  }, [live.containers, query, stateFilter, hostFilter]);

  // Compose projects are the natural grouping in a home lab.
  const grouped = useMemo(() => {
    const groups = new Map<string, ContainerSummary[]>();
    for (const c of filtered) {
      const key = c.composeProject ?? 'Standalone';
      const list = groups.get(key);
      if (list) list.push(c);
      else groups.set(key, [c]);
    }
    return [...groups.entries()].sort(([a], [b]) => {
      if (a === 'Standalone') return 1;
      if (b === 'Standalone') return -1;
      return a.localeCompare(b);
    });
  }, [filtered]);

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Containers</h1>
          <p className="muted mt-0.5 text-xs">
            {filtered.length} of {live.containers.length} shown
            {readOnly && ' · read-only mode'}
          </p>
        </div>
        <div className="flex items-center gap-1 rounded-lg border p-0.5">
          <button
            onClick={() => setView('grid')}
            aria-label="Grid view"
            aria-pressed={view === 'grid'}
            className={clsx('rounded p-1.5 transition', view === 'grid' ? 'bg-[var(--card-hover)]' : 'muted')}
          >
            <LayoutGrid size={15} aria-hidden />
          </button>
          <button
            onClick={() => setView('table')}
            aria-label="Table view"
            aria-pressed={view === 'table'}
            className={clsx('rounded p-1.5 transition', view === 'table' ? 'bg-[var(--card-hover)]' : 'muted')}
          >
            <List size={15} aria-hidden />
          </button>
        </div>
      </header>

      {/* Filters live in one row above the content. */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[200px] flex-1">
          <Search size={14} className="subtle absolute left-2.5 top-1/2 -translate-y-1/2" aria-hidden />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search name, image, or project…"
            className="pl-8"
            aria-label="Search containers"
          />
        </div>
        <Select value={stateFilter} onChange={(e) => setStateFilter(e.target.value as StateFilter)} aria-label="Filter by state">
          <option value="all">All states</option>
          <option value="running">Running</option>
          <option value="stopped">Not running</option>
          <option value="unhealthy">Unhealthy</option>
        </Select>
        {live.hosts.length > 1 && (
          <Select value={hostFilter} onChange={(e) => setHostFilter(e.target.value)} aria-label="Filter by host">
            <option value="all">All hosts</option>
            {live.hosts.map((h) => (
              <option key={h.id} value={h.id}>
                {h.name}
              </option>
            ))}
          </Select>
        )}
      </div>

      {filtered.length === 0 ? (
        <Card>
          <EmptyState
            icon={Boxes}
            title="No containers match"
            description={
              live.containers.length === 0
                ? 'NOC has not seen any containers yet. Check that the Docker socket is mounted and reachable.'
                : 'Try clearing the search or changing the filters.'
            }
          />
        </Card>
      ) : view === 'table' ? (
        <ContainerTable containers={filtered} readOnly={readOnly} onAction={() => void live.refresh()} />
      ) : (
        <div className="space-y-5">
          {grouped.map(([project, items]) => (
            <section key={project}>
              <h2 className="muted mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide">
                {project}
                <span className="subtle font-normal normal-case">({items.length})</span>
              </h2>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
                {items.map((c) => (
                  <ContainerCard
                    key={`${c.hostId}-${c.id}`}
                    container={c}
                    readOnly={readOnly}
                    onAction={() => void live.refresh()}
                  />
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

function ContainerCard({
  container: c,
  readOnly,
  onAction,
}: {
  container: ContainerSummary;
  readOnly: boolean;
  onAction: () => void;
}): ReactNode {
  const view = containerStatus(c);
  const href = `/containers/${encodeURIComponent(c.hostId)}/${encodeURIComponent(c.name)}`;

  return (
    <div className="card flex flex-col p-3 transition hover:bg-[var(--card-hover)]">
      <div className="flex items-start justify-between gap-2">
        <Link to={href} className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium hover:underline">{c.name}</p>
          <p className="subtle truncate text-[11px]">{shortImage(c.image)}</p>
        </Link>
        <StatusBadge tone={view.tone} label={view.label} pulse={view.tone === 'crit'} />
      </div>

      {c.state === 'running' && c.stats ? (
        <div className="mt-3 space-y-2">
          <div className="flex items-center gap-2">
            <span className="subtle w-8 shrink-0 text-[10px] uppercase">CPU</span>
            <Meter value={c.stats.cpuPctHost} className="flex-1" label={`${c.name} CPU`} />
            <span className="w-12 shrink-0 text-right font-mono text-[11px] tabular-nums">
              {formatPercent(c.stats.cpuPctHost, 1)}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <span className="subtle w-8 shrink-0 text-[10px] uppercase">RAM</span>
            <Meter value={c.stats.memPct} className="flex-1" label={`${c.name} memory`} />
            <span className="w-12 shrink-0 text-right font-mono text-[11px] tabular-nums">
              {formatBytes(c.stats.memUsedBytes, 0)}
            </span>
          </div>
          <p className="subtle font-mono text-[10px] tabular-nums">
            ↓{formatRate(c.stats.netRxBytesPerSec)} ↑{formatRate(c.stats.netTxBytesPerSec)}
          </p>
        </div>
      ) : (
        <p className="subtle mt-3 truncate text-[11px]">{c.status}</p>
      )}

      <div className="mt-3 flex items-center justify-between gap-2 border-t pt-2.5">
        <span className="subtle truncate text-[10px]">
          {c.hostName}
          {c.startedAt && c.state === 'running' ? ` · up ${formatRelative(c.startedAt).replace(' ago', '')}` : ''}
        </span>
        {!readOnly && <ContainerControls container={c} onAction={onAction} />}
      </div>
    </div>
  );
}

function ContainerTable({
  containers,
  readOnly,
  onAction,
}: {
  containers: ContainerSummary[];
  readOnly: boolean;
  onAction: () => void;
}): ReactNode {
  return (
    <Card padded={false}>
      {/* Wide table scrolls inside its own container; the page never does. */}
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="subtle border-b text-left text-[11px] uppercase tracking-wide">
              <th className="px-3 py-2 font-medium">Name</th>
              <th className="px-3 py-2 font-medium">Status</th>
              <th className="px-3 py-2 font-medium">Host</th>
              <th className="px-3 py-2 font-medium">Image</th>
              <th className="px-3 py-2 text-right font-medium">CPU</th>
              <th className="px-3 py-2 text-right font-medium">Memory</th>
              <th className="px-3 py-2 text-right font-medium">Net I/O</th>
              {!readOnly && <th className="px-3 py-2" />}
            </tr>
          </thead>
          <tbody>
            {containers.map((c) => {
              const view = containerStatus(c);
              return (
                <tr key={`${c.hostId}-${c.id}`} className="border-b last:border-0 hover:bg-[var(--card-hover)]">
                  <td className="px-3 py-2">
                    <Link
                      to={`/containers/${encodeURIComponent(c.hostId)}/${encodeURIComponent(c.name)}`}
                      className="font-medium hover:underline"
                    >
                      {c.name}
                    </Link>
                    {c.composeProject && <p className="subtle text-[10px]">{c.composeProject}</p>}
                  </td>
                  <td className="px-3 py-2">
                    <StatusBadge tone={view.tone} label={view.label} />
                  </td>
                  <td className="muted px-3 py-2 text-xs">{c.hostName}</td>
                  <td className="muted px-3 py-2 text-xs">{shortImage(c.image)}</td>
                  <td className="px-3 py-2 text-right font-mono text-xs tabular-nums">
                    {c.stats ? formatPercent(c.stats.cpuPctHost, 1) : '—'}
                  </td>
                  <td className="px-3 py-2 text-right font-mono text-xs tabular-nums">
                    {c.stats ? formatBytes(c.stats.memUsedBytes, 0) : '—'}
                  </td>
                  <td className="px-3 py-2 text-right font-mono text-[11px] tabular-nums">
                    {c.stats ? `↓${formatRate(c.stats.netRxBytesPerSec)} ↑${formatRate(c.stats.netTxBytesPerSec)}` : '—'}
                  </td>
                  {!readOnly && (
                    <td className="px-3 py-2 text-right">
                      <ContainerControls container={c} onAction={onAction} />
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

export function ContainerControls({
  container: c,
  onAction,
  size = 'sm',
}: {
  container: ContainerSummary;
  onAction: () => void;
  size?: 'sm' | 'md';
}): ReactNode {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const running = c.state === 'running';
  const paused = c.state === 'paused';

  const run = async (action: string): Promise<void> => {
    setBusy(action);
    try {
      await api.containerAction(c.hostId, c.id, action);
      toast(`${c.name}: ${action} sent`, 'ok');
      // Docker needs a moment to settle before the new state is visible.
      window.setTimeout(onAction, 1200);
    } catch (err) {
      toast(`${c.name}: ${(err as Error).message}`, 'crit');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex items-center gap-0.5">
      {running ? (
        <>
          <Button
            size={size}
            variant="ghost"
            icon={RotateCw}
            loading={busy === 'restart'}
            onClick={() => void run('restart')}
            title={`Restart ${c.name}`}
            aria-label={`Restart ${c.name}`}
          />
          <Button
            size={size}
            variant="ghost"
            icon={Pause}
            loading={busy === 'pause'}
            onClick={() => void run('pause')}
            title={`Pause ${c.name}`}
            aria-label={`Pause ${c.name}`}
          />
          <Button
            size={size}
            variant="ghost"
            icon={Square}
            loading={busy === 'stop'}
            onClick={() => void run('stop')}
            title={`Stop ${c.name}`}
            aria-label={`Stop ${c.name}`}
          />
        </>
      ) : (
        <Button
          size={size}
          variant="ghost"
          icon={Play}
          loading={busy === 'start' || busy === 'unpause'}
          onClick={() => void run(paused ? 'unpause' : 'start')}
          title={paused ? `Resume ${c.name}` : `Start ${c.name}`}
          aria-label={paused ? `Resume ${c.name}` : `Start ${c.name}`}
        />
      )}
    </div>
  );
}

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import clsx from 'clsx';
import { Play, Radio, Timer } from 'lucide-react';
import { api } from '../api/client';
import { ChartLegend, TimeSeriesChart, UptimeBars, type ChartSeries } from '../components/charts';
import { Button, Card, EmptyState, Select, StatusBadge, useToast } from '../components/ui';
import { useDocumentTitle } from '../lib/router';
import { formatMs, formatRelative } from '../lib/format';
import { checkStatus } from '../lib/status';
import type { CheckState, SeriesResponse } from '../api/types';
import type { LiveData } from '../hooks/useLive';

const RANGES = ['1h', '6h', '24h', '7d', '30d'] as const;

export function Checks({ live }: { live: LiveData }): ReactNode {
  useDocumentTitle('Checks');
  const [selected, setSelected] = useState<string | null>(null);

  // Grouping keeps a long check list navigable.
  const groups = useMemo(() => {
    const map = new Map<string, CheckState[]>();
    for (const c of live.checks) {
      const list = map.get(c.group);
      if (list) list.push(c);
      else map.set(c.group, [c]);
    }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [live.checks]);

  const up = live.checks.filter((c) => c.status === 'up').length;
  const down = live.checks.filter((c) => c.status === 'down').length;

  return (
    <div className="space-y-4">
      <header>
        <h1 className="text-xl font-semibold tracking-tight">Service checks</h1>
        <p className="muted mt-0.5 text-xs">
          {up} up · {down} down · {live.checks.length} total
        </p>
      </header>

      {live.checks.length === 0 ? (
        <Card>
          <EmptyState
            icon={Radio}
            title="No checks configured"
            description="Add HTTP or TCP checks under the checks: key in config/noc.yml to monitor your services."
          />
        </Card>
      ) : (
        groups.map(([group, checks]) => (
          <section key={group}>
            <h2 className="muted mb-2 text-xs font-semibold uppercase tracking-wide">{group}</h2>
            <div className="space-y-2">
              {checks.map((c) => (
                <CheckRow
                  key={c.id}
                  check={c}
                  expanded={selected === c.id}
                  onToggle={() => setSelected(selected === c.id ? null : c.id)}
                  onRan={() => void live.refresh()}
                  lastUpdate={live.lastUpdate}
                />
              ))}
            </div>
          </section>
        ))
      )}
    </div>
  );
}

function CheckRow({
  check,
  expanded,
  onToggle,
  onRan,
  lastUpdate,
}: {
  check: CheckState;
  expanded: boolean;
  onToggle: () => void;
  onRan: () => void;
  lastUpdate: number | null;
}): ReactNode {
  const toast = useToast();
  const view = checkStatus(check.status);
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<Array<{ ts: number; ok: number }>>([]);
  const [range, setRange] = useState<string>('24h');
  const [series, setSeries] = useState<SeriesResponse | null>(null);

  useEffect(() => {
    let cancelled = false;
    void api
      .checkResults(check.id, 40)
      .then((r) => {
        // Newest first from the API; the strip reads oldest to newest.
        if (!cancelled) setResults([...r].reverse().map((x) => ({ ts: x.ts, ok: x.ok })));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [check.id, lastUpdate]);

  useEffect(() => {
    if (!expanded) return;
    let cancelled = false;
    void api
      .series('check', check.id, ['latency_ms'], range)
      .then((r) => {
        if (!cancelled) setSeries(r);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [check.id, expanded, range, lastUpdate]);

  const latency: ChartSeries[] = useMemo(
    () => [
      {
        key: 'latency_ms',
        label: 'Response time',
        points: series?.series.latency_ms ?? [],
        format: (v) => formatMs(v),
      },
    ],
    [series],
  );

  const runNow = async (): Promise<void> => {
    setBusy(true);
    try {
      await api.runCheck(check.id);
      toast(`${check.name} checked`, 'ok');
      onRan();
    } catch (err) {
      toast((err as Error).message, 'crit');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card padded={false}>
      <div className="flex flex-wrap items-center gap-3 p-3">
        <button
          onClick={onToggle}
          className="flex min-w-0 flex-1 items-center gap-3 text-left"
          aria-expanded={expanded}
        >
          <StatusBadge tone={view.tone} label={view.label} pulse={check.status === 'down'} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium">{check.name}</span>
            <span className="subtle block truncate font-mono text-[11px]">{check.target}</span>
          </span>
        </button>

        <div className="flex items-center gap-4">
          <div className="hidden w-48 shrink-0 sm:block">
            <UptimeBars results={results} height={22} />
            <p className="subtle mt-1 text-right text-[10px] tabular-nums">last {results.length} checks</p>
          </div>

          <div className="text-right">
            <p className="font-mono text-xs font-medium tabular-nums">{formatMs(check.latencyMs)}</p>
            <p className="subtle text-[10px] tabular-nums">
              {check.uptime24h === null ? '—' : `${check.uptime24h.toFixed(2)}% 24h`}
            </p>
          </div>

          <Button size="sm" variant="ghost" icon={Play} loading={busy} onClick={() => void runNow()} title="Run now">
            Test
          </Button>
        </div>
      </div>

      {check.status !== 'up' && check.message && (
        <p
          className={clsx(
            'border-t px-3 py-2 text-xs',
            check.status === 'down' ? 'text-[var(--color-crit)]' : 'text-[var(--color-warn)]',
          )}
        >
          {check.message}
          {check.consecutiveFailures > 0 && ` · ${check.consecutiveFailures} consecutive failure(s)`}
        </p>
      )}

      {expanded && (
        <div className="space-y-3 border-t p-3">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <MiniStat label="Last checked" value={formatRelative(check.lastCheckedAt)} />
            <MiniStat label="Uptime 24h" value={check.uptime24h === null ? '—' : `${check.uptime24h.toFixed(2)}%`} />
            <MiniStat label="Uptime 7d" value={check.uptime7d === null ? '—' : `${check.uptime7d.toFixed(2)}%`} />
            <MiniStat label="Changed" value={formatRelative(check.lastStatusChangeAt)} />
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <h3 className="muted flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide">
                <Timer size={12} aria-hidden /> Response time
              </h3>
              <Select value={range} onChange={(e) => setRange(e.target.value)} aria-label="Time range">
                {RANGES.map((r) => (
                  <option key={r} value={r}>
                    Last {r}
                  </option>
                ))}
              </Select>
            </div>
            {/* One series needs no legend box — the heading names it — but the
                latest value is still printed for the relief rule. */}
            <ChartLegend series={latency} />
            <div className="mt-1.5">
              <TimeSeriesChart series={latency} yTickFormat={(v) => `${Math.round(v)}ms`} height={170} />
            </div>
          </div>
        </div>
      )}
    </Card>
  );
}

function MiniStat({ label, value }: { label: string; value: string }): ReactNode {
  return (
    <div className="rounded-lg border p-2.5">
      <p className="subtle text-[10px] uppercase tracking-wide">{label}</p>
      <p className="mt-0.5 font-mono text-xs font-medium tabular-nums">{value}</p>
    </div>
  );
}

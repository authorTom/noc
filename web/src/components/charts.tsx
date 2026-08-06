import { useMemo, type ReactNode } from 'react';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { SeriesPoint } from '../api/types';

/**
 * Categorical slots are assigned in fixed order and never cycled. Charts here
 * carry at most four series; past that the data is split into a second chart
 * rather than reaching for a fifth hue.
 */
export const SERIES_COLORS = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)', 'var(--series-4)'] as const;

export interface ChartSeries {
  key: string;
  label: string;
  points: SeriesPoint[];
  /** Formats values in the tooltip, the axis and the direct label. */
  format: (v: number) => string;
}

interface Row {
  ts: number;
  [key: string]: number | null;
}

/** Aligns several series onto one time axis so a single crosshair reads them all. */
function toRows(series: ChartSeries[]): Row[] {
  const byTs = new Map<number, Row>();
  for (const s of series) {
    for (const p of s.points) {
      let row = byTs.get(p.ts);
      if (!row) {
        row = { ts: p.ts };
        byTs.set(p.ts, row);
      }
      row[s.key] = p.value;
    }
  }
  return [...byTs.values()].sort((a, b) => a.ts - b.ts);
}

function formatAxisTime(ts: number, spanMs: number): string {
  const d = new Date(ts);
  if (spanMs > 3 * 86400_000) return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  if (spanMs > 86400_000) return d.toLocaleString([], { weekday: 'short', hour: '2-digit' });
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/**
 * Recharts injects these by cloning the element, and the exact prop type has
 * moved between major versions — declaring only what we read keeps this stable
 * across upgrades.
 */
interface TooltipInjectedProps {
  active?: boolean;
  payload?: Array<{ dataKey?: string | number; value?: number | string; color?: string }>;
  label?: number | string;
}

function ChartTooltip({
  active,
  payload,
  label,
  series,
}: TooltipInjectedProps & { series: ChartSeries[] }): ReactNode {
  if (!active || !payload?.length) return null;
  const byKey = new Map(series.map((s) => [s.key, s]));

  return (
    <div className="card px-2.5 py-2 text-xs shadow-lg">
      <p className="subtle mb-1.5 font-medium">
        {new Date(Number(label)).toLocaleString([], {
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        })}
      </p>
      <div className="space-y-1">
        {payload.map((entry) => {
          const s = byKey.get(String(entry.dataKey));
          if (!s) return null;
          return (
            <div key={s.key} className="flex items-center justify-between gap-4">
              <span className="flex items-center gap-1.5">
                <span
                  className="size-2 rounded-full ring-2 ring-[var(--card)]"
                  style={{ background: entry.color }}
                  aria-hidden
                />
                <span className="muted">{s.label}</span>
              </span>
              <span className="font-mono font-medium tabular-nums">
                {entry.value == null ? '—' : s.format(Number(entry.value))}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function TimeSeriesChart({
  series,
  height = 200,
  yDomain,
  yTickFormat,
}: {
  series: ChartSeries[];
  height?: number;
  /** Fixed domain for percentage charts so the shape doesn't lie about scale. */
  yDomain?: [number, number];
  yTickFormat?: (v: number) => string;
}): ReactNode {
  const rows = useMemo(() => toRows(series), [series]);
  const spanMs = rows.length > 1 ? rows[rows.length - 1]!.ts - rows[0]!.ts : 3600_000;

  if (rows.length === 0) {
    return (
      <div className="subtle flex items-center justify-center text-xs" style={{ height }}>
        No data recorded yet
      </div>
    );
  }

  const tickFormat = yTickFormat ?? series[0]?.format ?? ((v: number) => String(v));

  return (
    <div style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={rows} margin={{ top: 4, right: 4, bottom: 0, left: -8 }}>
          <defs>
            {series.map((s, i) => (
              <linearGradient key={s.key} id={`fill-${s.key}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={SERIES_COLORS[i % SERIES_COLORS.length]} stopOpacity={0.28} />
                <stop offset="100%" stopColor={SERIES_COLORS[i % SERIES_COLORS.length]} stopOpacity={0.02} />
              </linearGradient>
            ))}
          </defs>

          {/* Grid and axes stay recessive — the data is the figure. */}
          <CartesianGrid stroke="var(--grid)" strokeDasharray="2 4" vertical={false} />
          <XAxis
            dataKey="ts"
            type="number"
            domain={['dataMin', 'dataMax']}
            scale="time"
            tickFormatter={(v: number) => formatAxisTime(v, spanMs)}
            tick={{ fontSize: 10, fill: 'var(--fg-subtle)' }}
            axisLine={false}
            tickLine={false}
            minTickGap={40}
          />
          <YAxis
            domain={yDomain ?? ['auto', 'auto']}
            tickFormatter={tickFormat}
            tick={{ fontSize: 10, fill: 'var(--fg-subtle)' }}
            axisLine={false}
            tickLine={false}
            width={52}
          />
          <Tooltip
            content={<ChartTooltip series={series} />}
            cursor={{ stroke: 'var(--border-strong)', strokeWidth: 1, strokeDasharray: '3 3' }}
          />
          {series.map((s, i) => (
            <Area
              key={s.key}
              type="monotone"
              dataKey={s.key}
              stroke={SERIES_COLORS[i % SERIES_COLORS.length]}
              strokeWidth={2}
              fill={`url(#fill-${s.key})`}
              // A dot per sample would be noise; only the hovered point shows one.
              dot={false}
              activeDot={{ r: 4, strokeWidth: 2, stroke: 'var(--card)' }}
              isAnimationActive={false}
              connectNulls
            />
          ))}
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

/**
 * Legend with the latest value printed per series. The printed value is also
 * the relief for the light-mode slots that sit below 3:1 against white.
 */
export function ChartLegend({ series }: { series: ChartSeries[] }): ReactNode {
  if (series.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
      {series.map((s, i) => {
        const latest = s.points.length > 0 ? s.points[s.points.length - 1]!.value : null;
        return (
          <span key={s.key} className="flex items-center gap-1.5 text-xs">
            <span
              className="size-2 shrink-0 rounded-full"
              style={{ background: SERIES_COLORS[i % SERIES_COLORS.length] }}
              aria-hidden
            />
            <span className="muted">{s.label}</span>
            <span className="font-mono font-medium tabular-nums">{latest == null ? '—' : s.format(latest)}</span>
          </span>
        );
      })}
    </div>
  );
}

/**
 * Inline sparkline. Hand-drawn SVG rather than a chart library: it carries no
 * axes, legend or tooltip, so the library's machinery is pure overhead.
 */
export function Sparkline({
  points,
  width = 96,
  height = 24,
  tone = 'var(--series-1)',
  max,
}: {
  points: number[];
  width?: number;
  height?: number;
  tone?: string;
  /** Fixes the top of the scale — pass 100 for percentages. */
  max?: number;
}): ReactNode {
  const path = useMemo(() => {
    if (points.length < 2) return null;
    const hi = max ?? Math.max(...points, 0.0001);
    const lo = 0;
    const range = hi - lo || 1;
    const step = width / (points.length - 1);

    const coords = points.map((v, i) => {
      const x = i * step;
      const y = height - ((Math.min(v, hi) - lo) / range) * (height - 2) - 1;
      return [x, y] as const;
    });

    const line = coords.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
    const area = `${line} L${width},${height} L0,${height} Z`;
    return { line, area };
  }, [points, width, height, max]);

  if (!path) return <div style={{ width, height }} aria-hidden />;

  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden className="overflow-visible">
      <path d={path.area} fill={tone} opacity={0.14} />
      <path d={path.line} fill="none" stroke={tone} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

/**
 * Uptime strip — one rounded bar per check result, oldest to newest, with a
 * 2px surface gap between bars so adjacent states never merge.
 */
export function UptimeBars({
  results,
  height = 26,
}: {
  results: Array<{ ts: number; ok: number }>;
  height?: number;
}): ReactNode {
  if (results.length === 0) {
    return <p className="subtle text-xs">No history yet</p>;
  }

  return (
    // overflow-hidden keeps a long run of bars inside its column rather than
    // pushing into the value beside it; max-w stops a handful of early results
    // from rendering as one wide block.
    <div className="flex items-end gap-[2px] overflow-hidden" style={{ height }}>
      {results.map((r) => (
        <div
          key={r.ts}
          className="min-w-[2px] max-w-[6px] flex-1 rounded-[1px] transition-colors"
          style={{
            height: '100%',
            background: r.ok ? 'var(--color-ok)' : 'var(--color-crit)',
            opacity: r.ok ? 0.7 : 1,
          }}
          title={`${new Date(r.ts).toLocaleString()} — ${r.ok ? 'up' : 'down'}`}
        />
      ))}
    </div>
  );
}

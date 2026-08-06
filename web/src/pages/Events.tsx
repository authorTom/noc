import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Activity } from 'lucide-react';
import { api } from '../api/client';
import { Card, EmptyState, Select, StatusDot } from '../components/ui';
import { useDocumentTitle } from '../lib/router';
import { formatDateTime, formatRelative } from '../lib/format';
import { eventLabel, eventTone } from '../lib/status';
import type { SystemEvent } from '../api/types';
import type { LiveData } from '../hooks/useLive';

const SOURCES = [
  { value: 'all', label: 'All sources' },
  { value: 'docker', label: 'Docker' },
  { value: 'check', label: 'Checks' },
  { value: 'alert', label: 'Alerts' },
  { value: 'noc', label: 'NOC' },
] as const;

export function Events({ live }: { live: LiveData }): ReactNode {
  useDocumentTitle('Events');
  const [source, setSource] = useState('all');
  const [stored, setStored] = useState<SystemEvent[]>([]);

  useEffect(() => {
    void api
      .events(300, source === 'all' ? undefined : source)
      .then(setStored)
      .catch(() => {});
  }, [source]);

  // Merge the live stream with the stored history so new events appear instantly.
  const events = useMemo(() => {
    const liveMatching = source === 'all' ? live.events : live.events.filter((e) => e.source === source);
    const seen = new Set<string>();
    const merged: SystemEvent[] = [];
    for (const e of [...liveMatching, ...stored]) {
      const key = `${e.ts}|${e.action}|${e.entityId ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(e);
    }
    return merged.sort((a, b) => b.ts - a.ts).slice(0, 300);
  }, [live.events, stored, source]);

  // Day headers make a long feed scannable.
  const grouped = useMemo(() => {
    const map = new Map<string, SystemEvent[]>();
    for (const e of events) {
      const day = new Date(e.ts).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
      const list = map.get(day);
      if (list) list.push(e);
      else map.set(day, [e]);
    }
    return [...map.entries()];
  }, [events]);

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Events</h1>
          <p className="muted mt-0.5 text-xs">{events.length} recent events</p>
        </div>
        <Select value={source} onChange={(e) => setSource(e.target.value)} aria-label="Filter by source">
          {SOURCES.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </Select>
      </header>

      {events.length === 0 ? (
        <Card>
          <EmptyState
            icon={Activity}
            title="No events recorded"
            description="Container starts and stops, check state changes and alerts all land here."
          />
        </Card>
      ) : (
        <div className="space-y-4">
          {grouped.map(([day, items]) => (
            <section key={day}>
              <h2 className="muted mb-2 text-xs font-semibold uppercase tracking-wide">{day}</h2>
              <Card padded={false}>
                <ol>
                  {items.map((e, i) => (
                    <li
                      key={`${e.ts}-${i}`}
                      className="flex items-start gap-3 border-b px-3 py-2.5 last:border-0"
                    >
                      <span className="mt-1.5">
                        <StatusDot tone={eventTone(e.action)} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm">
                          <span className="font-medium">{e.entityLabel ?? e.entityId ?? 'system'}</span>{' '}
                          <span className="muted">{eventLabel(e.action).toLowerCase()}</span>
                        </p>
                        {e.detail && <p className="subtle mt-0.5 break-words text-xs">{e.detail}</p>}
                      </div>
                      <div className="shrink-0 text-right">
                        <p className="muted font-mono text-[11px] tabular-nums">{formatDateTime(e.ts).split(', ')[1]}</p>
                        <p className="subtle text-[10px]">
                          {e.hostId ?? e.source} · {formatRelative(e.ts)}
                        </p>
                      </div>
                    </li>
                  ))}
                </ol>
              </Card>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

import { useEffect, useState, type ReactNode } from 'react';
import clsx from 'clsx';
import { BellOff, BellRing, CheckCircle2, Plus, Trash2 } from 'lucide-react';
import { api } from '../api/client';
import { AlertCard } from '../components/AlertCard';
import { Button, Card, EmptyState, Input, Modal, Select, StatusBadge, useToast } from '../components/ui';
import { useDocumentTitle } from '../lib/router';
import { formatDateTime, formatDuration, formatRelative } from '../lib/format';
import { severityTone } from '../lib/status';
import type { Alert, Silence } from '../api/types';
import type { LiveData } from '../hooks/useLive';

type Tab = 'active' | 'history' | 'silences';

export function Alerts({ live }: { live: LiveData }): ReactNode {
  useDocumentTitle('Alerts');
  const [tab, setTab] = useState<Tab>('active');
  const [history, setHistory] = useState<Alert[]>([]);
  const [silences, setSilences] = useState<Silence[]>([]);
  const [silenceOpen, setSilenceOpen] = useState(false);

  useEffect(() => {
    if (tab === 'history') void api.alertHistory(150).then(setHistory).catch(() => {});
    if (tab === 'silences') void api.silences().then(setSilences).catch(() => {});
  }, [tab, live.lastUpdate]);

  const critical = live.alerts.filter((a) => a.severity === 'critical');
  const warnings = live.alerts.filter((a) => a.severity === 'warning');
  const info = live.alerts.filter((a) => a.severity === 'info');

  const TABS: Array<{ id: Tab; label: string; count?: number }> = [
    { id: 'active', label: 'Active', count: live.alerts.length },
    { id: 'history', label: 'History' },
    { id: 'silences', label: 'Silences', count: silences.length || undefined },
  ];

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Alerts</h1>
          <p className="muted mt-0.5 text-xs">
            {critical.length} critical · {warnings.length} warning · {info.length} info
          </p>
        </div>
        <Button icon={BellOff} onClick={() => setSilenceOpen(true)}>
          Add silence
        </Button>
      </header>

      <div className="flex gap-1 border-b" role="tablist">
        {TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={clsx(
              '-mb-px border-b-2 px-3 py-2 text-sm transition',
              tab === t.id
                ? 'border-[var(--color-accent)] font-medium text-[var(--color-accent)]'
                : 'muted border-transparent hover:text-[var(--fg)]',
            )}
          >
            {t.label}
            {t.count !== undefined && <span className="subtle ml-1.5 tabular-nums">{t.count}</span>}
          </button>
        ))}
      </div>

      {tab === 'active' &&
        (live.alerts.length === 0 ? (
          <Card>
            <EmptyState
              icon={CheckCircle2}
              title="No active alerts"
              description="Everything NOC monitors is within its thresholds right now."
            />
          </Card>
        ) : (
          <div className="space-y-4">
            {[
              { label: 'Critical', list: critical },
              { label: 'Warning', list: warnings },
              { label: 'Info', list: info },
            ]
              .filter((g) => g.list.length > 0)
              .map((g) => (
                <section key={g.label}>
                  <h2 className="muted mb-2 text-xs font-semibold uppercase tracking-wide">
                    {g.label} <span className="subtle">({g.list.length})</span>
                  </h2>
                  <div className="space-y-2">
                    {g.list.map((a) => (
                      <AlertCard key={a.fingerprint} alert={a} onChanged={() => void live.refresh()} />
                    ))}
                  </div>
                </section>
              ))}
          </div>
        ))}

      {tab === 'history' && <AlertHistory alerts={history} />}

      {tab === 'silences' && (
        <SilenceList silences={silences} onChanged={() => void api.silences().then(setSilences).catch(() => {})} />
      )}

      <SilenceModal
        open={silenceOpen}
        onClose={() => setSilenceOpen(false)}
        onCreated={(list) => {
          setSilences(list);
          setTab('silences');
        }}
      />
    </div>
  );
}

function AlertHistory({ alerts }: { alerts: Alert[] }): ReactNode {
  if (alerts.length === 0) {
    return (
      <Card>
        <EmptyState icon={BellRing} title="No alert history yet" description="Resolved alerts are kept for the configured retention window." />
      </Card>
    );
  }

  return (
    <Card padded={false}>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="subtle border-b text-left text-[11px] uppercase tracking-wide">
              <th className="px-3 py-2 font-medium">Severity</th>
              <th className="px-3 py-2 font-medium">Alert</th>
              <th className="px-3 py-2 font-medium">Started</th>
              <th className="px-3 py-2 font-medium">Duration</th>
              <th className="px-3 py-2 font-medium">Rule</th>
            </tr>
          </thead>
          <tbody>
            {alerts.map((a, i) => (
              <tr key={`${a.fingerprint}-${a.startedAt}-${i}`} className="border-b last:border-0">
                <td className="px-3 py-2">
                  <StatusBadge tone={severityTone(a.severity)} label={a.severity} />
                </td>
                <td className="px-3 py-2">
                  <p className="font-medium">{a.title}</p>
                  <p className="subtle text-[11px]">{a.description}</p>
                </td>
                <td className="muted whitespace-nowrap px-3 py-2 text-xs">{formatDateTime(a.startedAt)}</td>
                <td className="muted whitespace-nowrap px-3 py-2 font-mono text-xs tabular-nums">
                  {a.resolvedAt ? formatDuration((a.resolvedAt - a.startedAt) / 1000) : 'ongoing'}
                </td>
                <td className="subtle whitespace-nowrap px-3 py-2 font-mono text-[11px]">{a.ruleId}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function SilenceList({ silences, onChanged }: { silences: Silence[]; onChanged: () => void }): ReactNode {
  const toast = useToast();

  if (silences.length === 0) {
    return (
      <Card>
        <EmptyState
          icon={BellOff}
          title="No active silences"
          description="Silence a container, host, check or rule while you work on it — the alert still shows in the dashboard, it just stops notifying."
        />
      </Card>
    );
  }

  const remove = async (id: number): Promise<void> => {
    try {
      await api.removeSilence(id);
      toast('Silence removed', 'ok');
      onChanged();
    } catch (err) {
      toast((err as Error).message, 'crit');
    }
  };

  return (
    <div className="space-y-2">
      {silences.map((s) => (
        <Card key={s.id} className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="truncate font-mono text-sm">{s.pattern}</p>
            <p className="subtle mt-0.5 text-xs">
              {s.reason || 'No reason given'} · expires {formatRelative(s.expiresAt).replace(' ago', '')} from now
            </p>
          </div>
          <Button size="sm" variant="danger" icon={Trash2} onClick={() => void remove(s.id)}>
            Remove
          </Button>
        </Card>
      ))}
    </div>
  );
}

function SilenceModal({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (silences: Silence[]) => void;
}): ReactNode {
  const toast = useToast();
  const [pattern, setPattern] = useState('');
  const [reason, setReason] = useState('');
  const [duration, setDuration] = useState(60);
  const [busy, setBusy] = useState(false);

  const submit = async (): Promise<void> => {
    if (!pattern.trim()) return;
    setBusy(true);
    try {
      const list = await api.addSilence(pattern.trim(), reason.trim(), duration);
      toast('Silence added', 'ok');
      onCreated(list);
      setPattern('');
      setReason('');
      onClose();
    } catch (err) {
      toast((err as Error).message, 'crit');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Silence notifications">
      <div className="space-y-3">
        <div>
          <label htmlFor="pattern" className="muted mb-1 block text-xs font-medium">
            Pattern
          </label>
          <Input
            id="pattern"
            value={pattern}
            onChange={(e) => setPattern(e.target.value)}
            placeholder="plex, *arr, nas, container-cpu-high"
            autoFocus
          />
          <p className="subtle mt-1 text-[11px] leading-relaxed">
            Matched against the container/host/check name and the rule id. <code className="font-mono">*</code> is a
            wildcard, so <code className="font-mono">jellyfin*</code> silences everything starting with jellyfin.
          </p>
        </div>

        <div>
          <label htmlFor="reason" className="muted mb-1 block text-xs font-medium">
            Reason (optional)
          </label>
          <Input id="reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Migrating storage" />
        </div>

        <div>
          <label htmlFor="duration" className="muted mb-1 block text-xs font-medium">
            Duration
          </label>
          <Select id="duration" value={duration} onChange={(e) => setDuration(Number(e.target.value))} className="w-full">
            <option value={30}>30 minutes</option>
            <option value={60}>1 hour</option>
            <option value={240}>4 hours</option>
            <option value={720}>12 hours</option>
            <option value={1440}>1 day</option>
            <option value={10080}>1 week</option>
          </Select>
        </div>

        <div className="flex justify-end gap-2 pt-1">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" icon={Plus} loading={busy} onClick={() => void submit()} disabled={!pattern.trim()}>
            Add silence
          </Button>
        </div>
      </div>
    </Modal>
  );
}

import { useState, type ReactNode } from 'react';
import clsx from 'clsx';
import { BellOff, Check, X } from 'lucide-react';
import { api } from '../api/client';
import { formatRelative } from '../lib/format';
import { severityTone } from '../lib/status';
import { Button, StatusBadge, useToast } from './ui';
import { Link } from '../lib/router';
import type { Alert } from '../api/types';

export function AlertCard({
  alert,
  onChanged,
  compact = false,
}: {
  alert: Alert;
  onChanged?: () => void;
  compact?: boolean;
}): ReactNode {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const tone = severityTone(alert.severity);
  const acknowledged = alert.acknowledgedAt !== null;

  const run = async (action: 'ack' | 'dismiss'): Promise<void> => {
    setBusy(action);
    try {
      if (action === 'ack') {
        await api.acknowledgeAlert(alert.fingerprint);
        toast('Alert acknowledged — reminders paused', 'ok');
      } else {
        await api.dismissAlert(alert.fingerprint);
        toast('Alert dismissed. It will re-fire if the condition persists.', 'ok');
      }
      onChanged?.();
    } catch (err) {
      toast((err as Error).message, 'crit');
    } finally {
      setBusy(null);
    }
  };

  const link =
    alert.entityType === 'container'
      ? `/containers/${encodeURIComponent(alert.entityId.split('/')[0] ?? '')}/${encodeURIComponent(alert.entityId.split('/').slice(1).join('/'))}`
      : alert.entityType === 'check'
        ? '/checks'
        : '/hosts';

  return (
    <div
      className={clsx(
        'card flex gap-3 p-3 transition',
        alert.severity === 'critical' && !acknowledged && 'glow-crit',
        acknowledged && 'opacity-70',
      )}
    >
      <span
        className="w-1 shrink-0 rounded-full"
        style={{ background: `var(--color-${tone === 'crit' ? 'crit' : tone === 'warn' ? 'warn' : 'idle'})` }}
        aria-hidden
      />

      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge tone={tone} label={alert.severity} pulse={alert.severity === 'critical' && !acknowledged} />
          <Link to={link} className="truncate text-sm font-medium hover:underline">
            {alert.title}
          </Link>
          {acknowledged && (
            <span className="subtle inline-flex items-center gap-1 text-[10px] uppercase tracking-wide">
              <Check size={10} aria-hidden /> Acked
            </span>
          )}
        </div>

        {!compact && <p className="muted mt-1 text-xs leading-relaxed">{alert.description}</p>}

        <div className="subtle mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
          <span>Started {formatRelative(alert.startedAt)}</span>
          <span className="font-mono">{alert.ruleId}</span>
          {alert.notifyCount > 0 && (
            <span>
              Notified {alert.notifyCount}×{alert.lastNotifiedAt ? ` · last ${formatRelative(alert.lastNotifiedAt)}` : ''}
            </span>
          )}
        </div>
      </div>

      {onChanged && (
        <div className="flex shrink-0 flex-col justify-center gap-1">
          {!acknowledged && (
            <Button
              size="sm"
              variant="ghost"
              icon={BellOff}
              loading={busy === 'ack'}
              onClick={() => void run('ack')}
              title="Acknowledge — stops repeat notifications"
            >
              Ack
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            icon={X}
            loading={busy === 'dismiss'}
            onClick={() => void run('dismiss')}
            title="Dismiss — re-fires if the condition persists"
          >
            Clear
          </Button>
        </div>
      )}
    </div>
  );
}

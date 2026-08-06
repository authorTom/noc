import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { AlertTriangle, Download, FileWarning, KeyRound, RotateCcw, Send } from 'lucide-react';
import { api } from '../../api/client';
import { Button, Card, CardHeader, EmptyState, Input, Modal, useToast } from '../../components/ui';
import { formatRelative } from '../../lib/format';
import type { SettingsContext } from './index';
import type { NotificationLogEntry } from '../../api/types';

export function AdvancedTab({ ctx, authEnabled }: { ctx: SettingsContext; authEnabled: boolean }): ReactNode {
  const [confirmReload, setConfirmReload] = useState(false);

  return (
    <div className="grid items-start gap-4 xl:grid-cols-2">
      <Card>
        <CardHeader title="Export configuration" icon={Download} subtitle="Regenerate a noc.yml from the live settings" />
        <p className="muted text-xs leading-relaxed">
          Your settings live in NOC's database, not in <code className="font-mono">config/noc.yml</code>. Export writes a
          fresh YAML file from what is running now, so it can go back into git.
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <a href={api.exportUrl(false)} download="noc.yml">
            <Button icon={Download} variant="primary">
              Download (safe)
            </Button>
          </a>
          <a href={api.exportUrl(true)} download="noc-with-secrets.yml">
            <Button icon={FileWarning} variant="danger">
              Include secrets
            </Button>
          </a>
        </div>
        <p className="subtle mt-2 text-[11px] leading-relaxed">
          The safe export writes secrets as <code className="font-mono">{'${ENV_VAR}'}</code> references rather than
          values, so the file can be committed. The second contains live webhook URLs and tokens — treat it as a
          credential, not a config file.
        </p>
      </Card>

      <Card>
        <CardHeader title="Reload from file" icon={RotateCcw} subtitle="Discard UI changes and re-read noc.yml" />
        <p className="muted text-xs leading-relaxed">
          Re-seeds every editable section from <code className="font-mono">config/noc.yml</code>, replacing what you have
          configured here. Useful after restoring a config from git.
        </p>
        <div className="mt-3">
          <Button icon={RotateCcw} variant="danger" disabled={ctx.readOnly} onClick={() => setConfirmReload(true)}>
            Reload from file
          </Button>
        </div>
      </Card>

      {authEnabled && <ChangePassword />}
      <DeliveryLog />

      <Modal open={confirmReload} onClose={() => setConfirmReload(false)} title="Reload settings from file?">
        <div className="space-y-3">
          <p className="flex items-start gap-2 rounded-lg bg-[color-mix(in_srgb,var(--color-crit)_12%,transparent)] px-3 py-2 text-xs text-[var(--color-crit)]">
            <AlertTriangle size={14} className="mt-px shrink-0" aria-hidden />
            <span>
              Every host, check, channel and rule you have configured here will be replaced by whatever is in{' '}
              <code className="font-mono">config/noc.yml</code>. This cannot be undone — export first if you want a copy.
            </span>
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setConfirmReload(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={async () => {
                await ctx.save(() => api.reloadSettingsFromFile(), 'Settings reloaded from file');
                setConfirmReload(false);
              }}
            >
              Replace my settings
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

function ChangePassword(): ReactNode {
  const toast = useToast();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (next !== confirm) {
      toast('The new passwords do not match', 'crit');
      return;
    }
    setBusy(true);
    try {
      await api.changePassword(current, next);
      toast('Password changed', 'ok');
      setCurrent('');
      setNext('');
      setConfirm('');
    } catch (err) {
      toast((err as Error).message, 'crit');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader title="Change password" icon={KeyRound} />
      <form onSubmit={(e) => void submit(e)} className="space-y-2.5">
        <Input
          type="password"
          value={current}
          onChange={(e) => setCurrent(e.target.value)}
          placeholder="Current password"
          autoComplete="current-password"
          required
        />
        <Input
          type="password"
          value={next}
          onChange={(e) => setNext(e.target.value)}
          placeholder="New password (8+ characters)"
          autoComplete="new-password"
          minLength={8}
          required
        />
        <Input
          type="password"
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          placeholder="Confirm new password"
          autoComplete="new-password"
          required
        />
        <Button type="submit" variant="primary" loading={busy} className="w-full">
          Update password
        </Button>
      </form>
      <p className="subtle mt-2 text-[11px] leading-relaxed">
        The new hash is stored in the database. It only takes effect if{' '}
        <code className="font-mono">NOC_PASSWORD_HASH</code> is unset, so clear that from your compose file after
        changing the password here.
      </p>
    </Card>
  );
}

function DeliveryLog(): ReactNode {
  const [log, setLog] = useState<NotificationLogEntry[]>([]);

  useEffect(() => {
    void api.notificationLog(20).then(setLog).catch(() => {});
  }, []);

  return (
    <Card>
      <CardHeader title="Recent deliveries" icon={Send} subtitle="Last 20 notification attempts" />
      {log.length === 0 ? (
        <EmptyState icon={Send} title="Nothing sent yet" description="Send a test from the Notifications tab to confirm delivery works." />
      ) : (
        <ul className="space-y-1.5">
          {log.map((entry, i) => (
            <li key={`${entry.ts}-${i}`} className="flex items-start gap-2 text-xs">
              <span
                className="mt-1.5 size-1.5 shrink-0 rounded-full"
                style={{ background: entry.ok ? 'var(--color-ok)' : 'var(--color-crit)' }}
                aria-hidden
              />
              <span className="min-w-0 flex-1">
                <span className="font-medium capitalize">{entry.channelType}</span> <span className="muted">{entry.kind}</span>
                {entry.error && <span className="block text-[11px] text-[var(--color-crit)]">{entry.error}</span>}
              </span>
              <span className="subtle shrink-0 tabular-nums">{formatRelative(entry.ts)}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

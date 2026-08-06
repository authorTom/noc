import { useState, type ReactNode } from 'react';
import { Pencil, Play, Plus, Radio, Trash2 } from 'lucide-react';
import { api } from '../../api/client';
import { Button, Card, EmptyState, Modal, StatusBadge, useToast } from '../../components/ui';
import {
  FormGrid,
  KeyValueField,
  NumberField,
  NumberListField,
  SelectField,
  TextField,
  Toggle,
} from '../../components/form';
import type { SettingsContext } from './index';
import type { CheckSettings, HttpCheckSettings, TcpCheckSettings } from '../../api/types';

function blankHttp(): HttpCheckSettings {
  return {
    type: 'http',
    id: '',
    name: '',
    enabled: true,
    group: 'Services',
    url: '',
    method: 'GET',
    intervalSec: 60,
    timeoutMs: 8000,
    expectStatus: [200, 201, 204, 301, 302, 307, 308],
    followRedirects: true,
    verifyTls: true,
    headers: {},
    failureThreshold: 2,
    latencyWarnMs: 0,
  };
}

function blankTcp(): TcpCheckSettings {
  return {
    type: 'tcp',
    id: '',
    name: '',
    enabled: true,
    group: 'Services',
    host: '',
    port: 80,
    intervalSec: 60,
    timeoutMs: 5000,
    failureThreshold: 2,
    latencyWarnMs: 0,
  };
}

export function ChecksTab({ ctx }: { ctx: SettingsContext }): ReactNode {
  const { settings, readOnly } = ctx;
  const [editing, setEditing] = useState<CheckSettings | null>(null);
  const [isNew, setIsNew] = useState(false);
  const toast = useToast();

  const remove = async (check: CheckSettings): Promise<void> => {
    if (!confirm(`Delete the check "${check.name || check.id}"? Its uptime history is kept.`)) return;
    await ctx.save(() => api.deleteCheck(check.id), `Deleted ${check.name || check.id}`);
  };

  const runNow = async (id: string): Promise<void> => {
    try {
      const state = await api.runCheck(id);
      toast(`${state.name}: ${state.message ?? state.status}`, state.status === 'up' ? 'ok' : 'crit');
    } catch (err) {
      toast((err as Error).message, 'crit');
    }
  };

  const groups = [...new Set(settings.checks.map((c) => c.group))].sort();

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <p className="muted text-xs">HTTP and TCP probes for the services you care about.</p>
        <Button
          variant="primary"
          icon={Plus}
          disabled={readOnly}
          onClick={() => {
            setEditing(blankHttp());
            setIsNew(true);
          }}
        >
          Add check
        </Button>
      </div>

      {settings.checks.length === 0 ? (
        <Card>
          <EmptyState icon={Radio} title="No checks configured" description="Add one to monitor a service's availability." />
        </Card>
      ) : (
        groups.map((group) => (
          <section key={group}>
            <h3 className="muted mb-1.5 text-xs font-semibold uppercase tracking-wide">{group}</h3>
            <Card padded={false}>
              <ul>
                {settings.checks
                  .filter((c) => c.group === group)
                  .map((c) => (
                    <li key={c.id} className="flex flex-wrap items-center gap-3 border-b px-3 py-2.5 last:border-0">
                      <div className="min-w-0 flex-1">
                        <p className="flex items-center gap-2 text-sm font-medium">
                          {c.name || c.id}
                          <span className="subtle font-mono text-[10px] uppercase">{c.type}</span>
                          {!c.enabled && <StatusBadge tone="idle" label="disabled" />}
                        </p>
                        <p className="subtle truncate font-mono text-[11px]">
                          {c.type === 'http' ? c.url : `${c.host}:${c.port}`} · every {c.intervalSec}s
                        </p>
                      </div>
                      <div className="flex shrink-0 gap-1">
                        <Button size="sm" variant="ghost" icon={Play} onClick={() => void runNow(c.id)} title="Run now" />
                        <Button
                          size="sm"
                          variant="ghost"
                          icon={Pencil}
                          disabled={readOnly}
                          aria-label={`Edit ${c.id}`}
                          onClick={() => {
                            setEditing(structuredClone(c));
                            setIsNew(false);
                          }}
                        />
                        <Button
                          size="sm"
                          variant="ghost"
                          icon={Trash2}
                          disabled={readOnly}
                          aria-label={`Delete ${c.id}`}
                          onClick={() => void remove(c)}
                        />
                      </div>
                    </li>
                  ))}
              </ul>
            </Card>
          </section>
        ))
      )}

      {editing && (
        <CheckModal
          check={editing}
          isNew={isNew}
          onClose={() => setEditing(null)}
          onSave={async (check) => {
            const ok = await ctx.save(
              () => (isNew ? api.createCheck(check) : api.updateCheck(editing.id, check)),
              isNew ? `Added ${check.name || check.id}` : `Saved ${check.name || check.id}`,
            );
            if (ok) setEditing(null);
          }}
        />
      )}
    </div>
  );
}

function CheckModal({
  check: initial,
  isNew,
  onClose,
  onSave,
}: {
  check: CheckSettings;
  isNew: boolean;
  onClose: () => void;
  onSave: (check: CheckSettings) => Promise<void>;
}): ReactNode {
  const [check, setCheck] = useState(initial);
  const [saving, setSaving] = useState(false);

  /** Switching type replaces the whole object — the two shapes barely overlap. */
  const changeType = (type: 'http' | 'tcp'): void => {
    const base = type === 'http' ? blankHttp() : blankTcp();
    setCheck({
      ...base,
      id: check.id,
      name: check.name,
      group: check.group,
      enabled: check.enabled,
      intervalSec: check.intervalSec,
    } as CheckSettings);
  };

  const patch = (p: Partial<CheckSettings>): void => setCheck((c) => ({ ...c, ...p }) as CheckSettings);

  const valid = check.id && (check.type === 'http' ? check.url : check.host);

  return (
    <Modal open onClose={onClose} title={isNew ? 'Add check' : `Edit ${initial.name || initial.id}`} width="max-w-2xl">
      <div className="space-y-4">
        <FormGrid>
          <TextField
            label="ID"
            value={check.id}
            onChange={(id) => patch({ id })}
            required
            disabled={!isNew}
            placeholder="jellyfin"
            hint={isNew ? 'Used in metric keys, so it cannot change later.' : 'Fixed once created.'}
          />
          <TextField label="Display name" value={check.name ?? ''} onChange={(name) => patch({ name })} placeholder="Jellyfin" />
        </FormGrid>

        <FormGrid>
          <TextField
            label="Group"
            value={check.group}
            onChange={(group) => patch({ group })}
            placeholder="Media"
            hint="Checks are listed grouped by this."
          />
          <SelectField
            label="Type"
            value={check.type}
            onChange={changeType}
            options={[
              { value: 'http', label: 'HTTP — request a URL' },
              { value: 'tcp', label: 'TCP — open a port' },
            ]}
          />
        </FormGrid>

        <Toggle label="Enabled" checked={check.enabled} onChange={(v) => patch({ enabled: v })} />

        {check.type === 'http' ? (
          <div className="space-y-3 rounded-lg border p-3">
            <TextField
              label="URL"
              value={check.url}
              onChange={(url) => patch({ url })}
              required
              placeholder="http://192.168.1.10:8096/health"
            />
            <FormGrid>
              <SelectField
                label="Method"
                value={check.method}
                onChange={(method) => patch({ method })}
                options={[
                  { value: 'GET', label: 'GET' },
                  { value: 'HEAD', label: 'HEAD' },
                  { value: 'POST', label: 'POST' },
                ]}
              />
              <NumberListField
                label="Accepted status codes"
                values={check.expectStatus}
                onChange={(expectStatus) => patch({ expectStatus })}
                hint="Anything else counts as a failure."
              />
            </FormGrid>
            <TextField
              label="Body must contain (optional)"
              value={check.expectBody ?? ''}
              onChange={(expectBody) => patch({ expectBody: expectBody || undefined })}
              placeholder="Healthy"
              hint="Catches a service that answers 200 while broken."
            />
            <KeyValueField
              label="Request headers"
              values={check.headers}
              onChange={(headers) => patch({ headers })}
              valueIsSecret
              hint="Stored encrypted — these often carry API keys."
            />
            <FormGrid>
              <Toggle label="Follow redirects" checked={check.followRedirects} onChange={(v) => patch({ followRedirects: v })} />
              <Toggle
                label="Verify TLS certificate"
                checked={check.verifyTls}
                onChange={(v) => patch({ verifyTls: v })}
                hint="Turn off for self-signed certificates."
              />
            </FormGrid>
          </div>
        ) : (
          <div className="rounded-lg border p-3">
            <FormGrid>
              <TextField label="Host" value={check.host} onChange={(host) => patch({ host })} required placeholder="192.168.1.1" />
              <NumberField label="Port" value={check.port} onChange={(port) => patch({ port })} min={1} max={65535} />
            </FormGrid>
          </div>
        )}

        <div className="rounded-lg border p-3">
          <h3 className="mb-3 text-xs font-semibold uppercase tracking-wide">Timing</h3>
          <FormGrid>
            <NumberField
              label="Interval"
              value={check.intervalSec}
              onChange={(intervalSec) => patch({ intervalSec })}
              min={5}
              suffix="sec"
            />
            <NumberField
              label="Timeout"
              value={check.timeoutMs}
              onChange={(timeoutMs) => patch({ timeoutMs })}
              min={500}
              step={500}
              suffix="ms"
            />
            <NumberField
              label="Failures before down"
              value={check.failureThreshold}
              onChange={(failureThreshold) => patch({ failureThreshold })}
              min={1}
              hint="Consecutive failures needed. 2 or more avoids paging on a single blip."
            />
            <NumberField
              label="Slow threshold"
              value={check.latencyWarnMs}
              onChange={(latencyWarnMs) => patch({ latencyWarnMs })}
              min={0}
              step={100}
              suffix="ms"
              hint="Marks the check degraded above this. 0 disables."
            />
          </FormGrid>
        </div>

        <div className="flex justify-end gap-2 border-t pt-3">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            loading={saving}
            disabled={!valid}
            onClick={async () => {
              setSaving(true);
              await onSave(check);
              setSaving(false);
            }}
          >
            {isNew ? 'Add check' : 'Save'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

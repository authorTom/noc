import { useState, type ReactNode } from 'react';
import clsx from 'clsx';
import { CheckCircle2, Pencil, Plug, Plus, Server, Trash2, XCircle } from 'lucide-react';
import { api } from '../../api/client';
import { Button, Card, EmptyState, Modal, StatusBadge, useToast } from '../../components/ui';
import { FormGrid, NumberField, SecretField, SelectField, TextField, Toggle } from '../../components/form';
import type { SettingsContext } from './index';
import type { DockerHostSettings, HostTestResult, MetricsProvider } from '../../api/types';

function blankHost(): DockerHostSettings {
  return {
    id: '',
    name: '',
    enabled: true,
    type: 'tcp',
    socketPath: '/var/run/docker.sock',
    host: '',
    port: 2375,
    apiVersion: '',
    metrics: { provider: 'none' },
  };
}

export function DockerHostsTab({ ctx }: { ctx: SettingsContext }): ReactNode {
  const { settings, readOnly } = ctx;
  const [editing, setEditing] = useState<DockerHostSettings | null>(null);
  const [isNew, setIsNew] = useState(false);
  const toast = useToast();

  const remove = async (host: DockerHostSettings): Promise<void> => {
    if (!confirm(`Remove "${host.name || host.id}"? Its containers disappear from the dashboard, but stored history is kept.`)) {
      return;
    }
    await ctx.save(() => api.deleteHost(host.id), `Removed ${host.name || host.id}`);
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <p className="muted text-xs">
          Each host needs a way to reach the Docker API and, separately, a source for host CPU/RAM/disk — the Docker API
          cannot report those.
        </p>
        <Button
          variant="primary"
          icon={Plus}
          disabled={readOnly}
          onClick={() => {
            setEditing(blankHost());
            setIsNew(true);
          }}
        >
          Add host
        </Button>
      </div>

      {settings.dockerHosts.length === 0 ? (
        <Card>
          <EmptyState icon={Server} title="No Docker hosts" description="Add one to start monitoring containers." />
        </Card>
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">
          {settings.dockerHosts.map((h) => (
            <Card key={h.id} className="flex flex-col">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="flex items-center gap-2 text-sm font-medium">
                    {h.name || h.id}
                    {!h.enabled && <StatusBadge tone="idle" label="disabled" />}
                  </p>
                  <p className="subtle mt-0.5 font-mono text-[11px]">{h.id}</p>
                </div>
                <div className="flex shrink-0 gap-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={Pencil}
                    disabled={readOnly}
                    aria-label={`Edit ${h.id}`}
                    onClick={() => {
                      setEditing(structuredClone(h));
                      setIsNew(false);
                    }}
                  />
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={Trash2}
                    disabled={readOnly}
                    aria-label={`Delete ${h.id}`}
                    onClick={() => void remove(h)}
                  />
                </div>
              </div>

              <dl className="muted mt-3 space-y-1 border-t pt-2.5 text-xs">
                <Row label="Docker API" value={h.type === 'socket' ? h.socketPath : `${h.host}:${h.port}`} />
                <Row label="Transport" value={h.type === 'socket' ? 'unix socket' : h.tls ? 'tcp + TLS' : 'tcp'} />
                <Row
                  label="Host metrics"
                  value={
                    h.metrics.provider === 'none'
                      ? 'not collected'
                      : h.metrics.provider === 'procfs'
                        ? `procfs (${h.metrics.procPath})`
                        : `node_exporter (${h.metrics.url})`
                  }
                />
              </dl>
            </Card>
          ))}
        </div>
      )}

      {editing && (
        <HostModal
          host={editing}
          isNew={isNew}
          onClose={() => setEditing(null)}
          onSave={async (host) => {
            const ok = await ctx.save(
              () => (isNew ? api.createHost(host) : api.updateHost(editing.id, host)),
              isNew ? `Added ${host.name || host.id}` : `Saved ${host.name || host.id}`,
            );
            if (ok) setEditing(null);
          }}
          onTest={async (host) => {
            try {
              return await api.testHost(host);
            } catch (err) {
              toast((err as Error).message, 'crit');
              return null;
            }
          }}
        />
      )}
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }): ReactNode {
  return (
    <div className="flex items-start justify-between gap-3">
      <dt>{label}</dt>
      <dd className="min-w-0 truncate text-right font-mono text-[11px] text-[var(--fg)]">{value}</dd>
    </div>
  );
}

function HostModal({
  host: initial,
  isNew,
  onClose,
  onSave,
  onTest,
}: {
  host: DockerHostSettings;
  isNew: boolean;
  onClose: () => void;
  onSave: (host: DockerHostSettings) => Promise<void>;
  onTest: (host: DockerHostSettings) => Promise<HostTestResult | null>;
}): ReactNode {
  const [host, setHost] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<HostTestResult | null>(null);
  const [useTls, setUseTls] = useState(!!initial.tls);

  const set = <K extends keyof DockerHostSettings>(key: K, value: DockerHostSettings[K]): void => {
    setHost((h) => ({ ...h, [key]: value }));
    setResult(null);
  };

  const setMetrics = (patch: Partial<DockerHostSettings['metrics']>): void => {
    setHost((h) => ({ ...h, metrics: { ...h.metrics, ...patch } }));
    setResult(null);
  };

  const changeProvider = (provider: MetricsProvider): void => {
    // Each provider needs its own defaults, so rebuild rather than merge.
    if (provider === 'procfs') {
      setMetricsWhole({ provider, procPath: '/host/proc', sysPath: '/host/sys', rootPath: '/host/root', filesystems: [] });
    } else if (provider === 'node-exporter') {
      setMetricsWhole({ provider, url: '', timeoutMs: 5000 });
    } else {
      setMetricsWhole({ provider: 'none' });
    }
  };

  const setMetricsWhole = (metrics: DockerHostSettings['metrics']): void => {
    setHost((h) => ({ ...h, metrics }));
    setResult(null);
  };

  const toggleTls = (on: boolean): void => {
    setUseTls(on);
    setHost((h) => ({
      ...h,
      tls: on ? (h.tls ?? { ca: '', cert: '', key: '', rejectUnauthorized: true }) : undefined,
      port: on && h.port === 2375 ? 2376 : h.port,
    }));
  };

  return (
    <Modal open onClose={onClose} title={isNew ? 'Add Docker host' : `Edit ${initial.name || initial.id}`} width="max-w-2xl">
      <div className="space-y-4">
        <FormGrid>
          <TextField
            label="ID"
            value={host.id}
            onChange={(id) => set('id', id)}
            required
            disabled={!isNew}
            placeholder="nas"
            hint={isNew ? 'Letters, numbers, dash and underscore. Used in metric keys, so it cannot change later.' : 'Fixed once created.'}
          />
          <TextField
            label="Display name"
            value={host.name ?? ''}
            onChange={(name) => set('name', name)}
            placeholder="Synology NAS"
          />
        </FormGrid>

        <Toggle label="Enabled" checked={host.enabled} onChange={(v) => set('enabled', v)} hint="Disabled hosts are not polled." />

        <div className="space-y-3 rounded-lg border p-3">
          <h3 className="text-xs font-semibold uppercase tracking-wide">Docker API</h3>

          <SelectField
            label="Connection"
            value={host.type}
            onChange={(type) => set('type', type)}
            options={[
              { value: 'socket', label: 'Unix socket — the machine running NOC' },
              { value: 'tcp', label: 'TCP — a socket proxy or a remote daemon' },
            ]}
          />

          {host.type === 'socket' ? (
            <TextField
              label="Socket path"
              value={host.socketPath}
              onChange={(socketPath) => set('socketPath', socketPath)}
              hint="Must be mounted into the NOC container. Remember this grants root-equivalent access to that machine."
            />
          ) : (
            <>
              <FormGrid>
                <TextField
                  label="Host"
                  value={host.host ?? ''}
                  onChange={(h) => set('host', h)}
                  required
                  placeholder="socket-proxy or 192.168.1.20"
                />
                <NumberField label="Port" value={host.port} onChange={(port) => set('port', port)} min={1} max={65535} />
              </FormGrid>

              <Toggle
                label="Use mutual TLS"
                checked={useTls}
                onChange={toggleTls}
                hint="Required for a daemon exposed across networks. Plain TCP on 2375 is unauthenticated — anyone who reaches it controls that machine."
              />

              {useTls && host.tls && (
                <div className="space-y-3 border-l-2 pl-3">
                  <TextField
                    label="CA certificate path"
                    value={host.tls.ca ?? ''}
                    onChange={(ca) => set('tls', { ...host.tls!, ca })}
                    placeholder="/certs/nas/ca.pem"
                    hint="Paths inside the NOC container — mount your certificates in."
                  />
                  <FormGrid>
                    <TextField
                      label="Client certificate"
                      value={host.tls.cert ?? ''}
                      onChange={(cert) => set('tls', { ...host.tls!, cert })}
                      placeholder="/certs/nas/cert.pem"
                    />
                    <TextField
                      label="Client key"
                      value={host.tls.key ?? ''}
                      onChange={(key) => set('tls', { ...host.tls!, key })}
                      placeholder="/certs/nas/key.pem"
                    />
                  </FormGrid>
                  <Toggle
                    label="Verify the server certificate"
                    checked={host.tls.rejectUnauthorized}
                    onChange={(v) => set('tls', { ...host.tls!, rejectUnauthorized: v })}
                    hint="Turn off only for a self-signed certificate you generated yourself."
                  />
                </div>
              )}
            </>
          )}
        </div>

        <div className="space-y-3 rounded-lg border p-3">
          <h3 className="text-xs font-semibold uppercase tracking-wide">Host metrics</h3>

          <SelectField
            label="Source"
            value={host.metrics.provider}
            onChange={changeProvider}
            options={[
              { value: 'none', label: 'None — containers only' },
              { value: 'procfs', label: 'procfs — the machine running NOC' },
              { value: 'node-exporter', label: 'node_exporter — any machine' },
            ]}
            hint="The Docker API cannot report host CPU, RAM or disk, so this is configured separately."
          />

          {host.metrics.provider === 'procfs' && (
            <FormGrid>
              <TextField
                label="/proc path"
                value={host.metrics.procPath ?? ''}
                onChange={(procPath) => setMetrics({ procPath })}
                hint="Mount the host's /proc here."
              />
              <TextField
                label="/sys path"
                value={host.metrics.sysPath ?? ''}
                onChange={(sysPath) => setMetrics({ sysPath })}
              />
              <TextField
                label="Root filesystem path"
                value={host.metrics.rootPath ?? ''}
                onChange={(rootPath) => setMetrics({ rootPath })}
                hint="Where the host's / is mounted, for disk usage."
                className="sm:col-span-2"
              />
            </FormGrid>
          )}

          {host.metrics.provider === 'node-exporter' && (
            <>
              <TextField
                label="Metrics URL"
                value={host.metrics.url ?? ''}
                onChange={(url) => setMetrics({ url })}
                required
                placeholder="http://192.168.1.20:9100/metrics"
                hint="Run one node_exporter container on that machine and point here."
              />
              <FormGrid>
                <TextField
                  label="Username (optional)"
                  value={host.metrics.username ?? ''}
                  onChange={(username) => setMetrics({ username })}
                  hint="Only if the exporter is behind basic auth."
                />
                <SecretField
                  label="Password (optional)"
                  value={host.metrics.password ?? ''}
                  isSet={!!host.metrics.passwordSet}
                  onChange={(password) => setMetrics({ password })}
                />
              </FormGrid>
            </>
          )}
        </div>

        {result && <TestResult result={result} />}

        <div className="flex flex-wrap justify-end gap-2 border-t pt-3">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            icon={Plug}
            loading={testing}
            onClick={async () => {
              setTesting(true);
              setResult(await onTest(host));
              setTesting(false);
            }}
          >
            Test connection
          </Button>
          <Button
            variant="primary"
            loading={saving}
            disabled={!host.id || (host.type === 'tcp' && !host.host)}
            onClick={async () => {
              setSaving(true);
              await onSave(host);
              setSaving(false);
            }}
          >
            {isNew ? 'Add host' : 'Save'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function TestResult({ result }: { result: HostTestResult }): ReactNode {
  const rows = [
    { label: 'Docker API', ...result.docker },
    ...(result.metrics ? [{ label: 'Host metrics', ...result.metrics }] : []),
  ];

  return (
    <div className="space-y-1.5">
      {rows.map((r) => (
        <p
          key={r.label}
          className={clsx(
            'flex items-start gap-2 rounded-lg px-2.5 py-2 text-xs',
            r.ok
              ? 'bg-[color-mix(in_srgb,var(--color-ok)_12%,transparent)] text-[var(--color-ok)]'
              : 'bg-[color-mix(in_srgb,var(--color-crit)_12%,transparent)] text-[var(--color-crit)]',
          )}
        >
          {r.ok ? (
            <CheckCircle2 size={13} className="mt-px shrink-0" aria-hidden />
          ) : (
            <XCircle size={13} className="mt-px shrink-0" aria-hidden />
          )}
          <span>
            <strong>{r.label}:</strong> {r.message}
          </span>
        </p>
      ))}
    </div>
  );
}

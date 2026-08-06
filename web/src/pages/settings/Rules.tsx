import { useState, type ReactNode } from 'react';
import clsx from 'clsx';
import { Pencil, Plus, SlidersHorizontal, Trash2 } from 'lucide-react';
import { api } from '../../api/client';
import { Button, Card, EmptyState, Modal, StatusBadge } from '../../components/ui';
import { FormGrid, NumberField, SelectField, TagsField, TextField, Toggle } from '../../components/form';
import { formatDuration } from '../../lib/format';
import { severityTone } from '../../lib/status';
import type { SettingsContext } from './index';
import type { RuleSettings, RuleType, Severity } from '../../api/types';

/** What each rule type watches, and what its threshold means. */
const RULE_META: Record<RuleType, { label: string; describes: string; unit: '%' | 'ms' | 'count' | null }> = {
  container_state: { label: 'Container stopped', describes: 'Non-zero exit, dead, or down despite restart: always', unit: null },
  container_health: { label: 'Container unhealthy', describes: 'The Docker healthcheck is failing', unit: null },
  container_restarts: { label: 'Container restart loop', describes: 'Restarts within a rolling 10-minute window', unit: 'count' },
  container_cpu: { label: 'Container CPU high', describes: "Share of the whole host's CPU, not of one core", unit: '%' },
  container_mem: { label: 'Container memory high', describes: "Share of the container's memory limit", unit: '%' },
  host_unreachable: { label: 'Host unreachable', describes: 'The Docker daemon stopped responding', unit: null },
  host_cpu: { label: 'Host CPU high', describes: 'Whole-machine CPU utilisation', unit: '%' },
  host_mem: { label: 'Host memory high', describes: 'Whole-machine memory utilisation', unit: '%' },
  host_disk: { label: 'Host disk high', describes: 'Any filesystem — fires once per mountpoint', unit: '%' },
  check_down: { label: 'Check down', describes: 'An uptime check failed its failure threshold', unit: null },
  check_latency: { label: 'Check slow', describes: 'A check responded slower than this', unit: 'ms' },
};

const SCOPE_BY_TYPE: Record<RuleType, Array<'hosts' | 'containers' | 'checks'>> = {
  container_state: ['hosts', 'containers'],
  container_health: ['hosts', 'containers'],
  container_restarts: ['hosts', 'containers'],
  container_cpu: ['hosts', 'containers'],
  container_mem: ['hosts', 'containers'],
  host_unreachable: ['hosts'],
  host_cpu: ['hosts'],
  host_mem: ['hosts'],
  host_disk: ['hosts'],
  check_down: ['checks'],
  check_latency: ['checks'],
};

function blankRule(): RuleSettings {
  return {
    id: '',
    type: 'container_cpu',
    enabled: true,
    severity: 'warning',
    threshold: 90,
    forSec: 300,
    hosts: ['*'],
    containers: ['*'],
    checks: ['*'],
    exclude: [],
  };
}

export function RulesTab({ ctx }: { ctx: SettingsContext }): ReactNode {
  const { settings, readOnly } = ctx;
  const [editing, setEditing] = useState<RuleSettings | null>(null);
  const [isNew, setIsNew] = useState(false);

  const remove = async (rule: RuleSettings): Promise<void> => {
    if (!confirm(`Delete the rule "${rule.id}"? Any alerts it raised will resolve.`)) return;
    await ctx.save(() => api.deleteRule(rule.id), `Deleted ${rule.id}`);
  };

  const toggle = async (rule: RuleSettings): Promise<void> => {
    await ctx.save(
      () => api.updateRule(rule.id, { ...rule, enabled: !rule.enabled }),
      `${rule.id} ${rule.enabled ? 'disabled' : 'enabled'}`,
    );
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <p className="muted text-xs">
          <strong>Must hold for</strong> is what separates a useful alert from a noisy one — a brief spike never fires.
        </p>
        <Button
          variant="primary"
          icon={Plus}
          disabled={readOnly}
          onClick={() => {
            setEditing(blankRule());
            setIsNew(true);
          }}
        >
          Add rule
        </Button>
      </div>

      {settings.alerts.rules.length === 0 ? (
        <Card>
          <EmptyState icon={SlidersHorizontal} title="No alert rules" description="Nothing will ever alert until you add one." />
        </Card>
      ) : (
        <Card padded={false}>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="subtle border-b text-left text-[11px] uppercase tracking-wide">
                  <th className="px-3 py-2 font-medium">Rule</th>
                  <th className="px-3 py-2 font-medium">Severity</th>
                  <th className="px-3 py-2 text-right font-medium">Threshold</th>
                  <th className="px-3 py-2 text-right font-medium">Must hold for</th>
                  <th className="px-3 py-2 font-medium">Scope</th>
                  <th className="px-3 py-2" />
                </tr>
              </thead>
              <tbody>
                {settings.alerts.rules.map((r) => {
                  const meta = RULE_META[r.type];
                  return (
                    <tr key={r.id} className={clsx('border-b last:border-0', !r.enabled && 'opacity-50')}>
                      <td className="px-3 py-2">
                        <p className="font-mono text-xs font-medium">{r.id}</p>
                        <p className="subtle text-[11px]">{meta?.label ?? r.type}</p>
                      </td>
                      <td className="px-3 py-2">
                        <StatusBadge tone={severityTone(r.severity)} label={r.enabled ? r.severity : 'disabled'} />
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-xs tabular-nums">
                        {meta?.unit ? `${r.threshold}${meta.unit === 'count' ? '' : meta.unit}` : '—'}
                      </td>
                      <td className="muted px-3 py-2 text-right font-mono text-xs tabular-nums">
                        {r.forSec === 0 ? 'immediately' : formatDuration(r.forSec)}
                      </td>
                      <td className="subtle px-3 py-2 font-mono text-[11px]">{scopeLabel(r)}</td>
                      <td className="px-3 py-2">
                        <div className="flex justify-end gap-1">
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={readOnly}
                            onClick={() => void toggle(r)}
                            title={r.enabled ? 'Disable' : 'Enable'}
                          >
                            {r.enabled ? 'Disable' : 'Enable'}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            icon={Pencil}
                            disabled={readOnly}
                            aria-label={`Edit ${r.id}`}
                            onClick={() => {
                              setEditing(structuredClone(r));
                              setIsNew(false);
                            }}
                          />
                          <Button
                            size="sm"
                            variant="ghost"
                            icon={Trash2}
                            disabled={readOnly}
                            aria-label={`Delete ${r.id}`}
                            onClick={() => void remove(r)}
                          />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {editing && (
        <RuleModal
          rule={editing}
          isNew={isNew}
          onClose={() => setEditing(null)}
          onSave={async (rule) => {
            const ok = await ctx.save(
              () => (isNew ? api.createRule(rule) : api.updateRule(editing.id, rule)),
              isNew ? `Added ${rule.id}` : `Saved ${rule.id}`,
            );
            if (ok) setEditing(null);
          }}
        />
      )}
    </div>
  );
}

function scopeLabel(r: RuleSettings): string {
  const parts: string[] = [];
  const scopes = SCOPE_BY_TYPE[r.type] ?? [];
  if (scopes.includes('hosts') && r.hosts.join(',') !== '*') parts.push(`hosts: ${r.hosts.join(', ')}`);
  if (scopes.includes('containers') && r.containers.join(',') !== '*') parts.push(`containers: ${r.containers.join(', ')}`);
  if (scopes.includes('checks') && r.checks.join(',') !== '*') parts.push(`checks: ${r.checks.join(', ')}`);
  if (r.exclude.length > 0) parts.push(`except: ${r.exclude.join(', ')}`);
  return parts.length > 0 ? parts.join(' · ') : 'everything';
}

function RuleModal({
  rule: initial,
  isNew,
  onClose,
  onSave,
}: {
  rule: RuleSettings;
  isNew: boolean;
  onClose: () => void;
  onSave: (rule: RuleSettings) => Promise<void>;
}): ReactNode {
  const [rule, setRule] = useState(initial);
  const [saving, setSaving] = useState(false);
  const meta = RULE_META[rule.type];
  const scopes = SCOPE_BY_TYPE[rule.type] ?? [];

  const patch = (p: Partial<RuleSettings>): void => setRule((r) => ({ ...r, ...p }));

  return (
    <Modal open onClose={onClose} title={isNew ? 'Add alert rule' : `Edit ${initial.id}`} width="max-w-2xl">
      <div className="space-y-4">
        <FormGrid>
          <TextField
            label="ID"
            value={rule.id}
            onChange={(id) => patch({ id })}
            required
            disabled={!isNew}
            placeholder="container-cpu-high"
            hint={isNew ? 'Shown on every alert this rule raises.' : 'Fixed once created.'}
          />
          <SelectField
            label="Condition"
            value={rule.type}
            onChange={(type: RuleType) => patch({ type })}
            options={Object.entries(RULE_META).map(([value, m]) => ({ value: value as RuleType, label: m.label }))}
            hint={meta?.describes}
          />
        </FormGrid>

        <Toggle label="Enabled" checked={rule.enabled} onChange={(v) => patch({ enabled: v })} />

        <FormGrid>
          <SelectField
            label="Severity"
            value={rule.severity}
            onChange={(severity: Severity) => patch({ severity })}
            options={[
              { value: 'info', label: 'info' },
              { value: 'warning', label: 'warning' },
              { value: 'critical', label: 'critical' },
            ]}
            hint="Channels filter on this, so it decides who gets told."
          />
          {meta?.unit ? (
            <NumberField
              label="Threshold"
              value={rule.threshold}
              onChange={(threshold) => patch({ threshold })}
              min={0}
              max={meta.unit === '%' ? 100 : undefined}
              suffix={meta.unit === 'count' ? 'restarts' : meta.unit}
            />
          ) : (
            <div className="muted self-end rounded-lg border border-dashed p-2.5 text-[11px]">
              This condition has no threshold — it either holds or it does not.
            </div>
          )}
        </FormGrid>

        <NumberField
          label="Must hold for"
          value={rule.forSec}
          onChange={(forSec) => patch({ forSec })}
          min={0}
          step={30}
          suffix="sec"
          hint="The condition must stay true this long before the alert fires. 0 fires on the first evaluation."
        />

        <div className="space-y-3 rounded-lg border p-3">
          <h3 className="text-xs font-semibold uppercase tracking-wide">Scope</h3>
          <p className="subtle text-[11px]">
            <code className="font-mono">*</code> matches everything. Patterns are case-insensitive and support{' '}
            <code className="font-mono">*</code> as a wildcard, so <code className="font-mono">jellyfin*</code> matches
            every container whose name starts with it.
          </p>

          {scopes.includes('hosts') && (
            <TagsField label="Hosts" values={rule.hosts} onChange={(hosts) => patch({ hosts })} placeholder="host id…" />
          )}
          {scopes.includes('containers') && (
            <TagsField
              label="Containers"
              values={rule.containers}
              onChange={(containers) => patch({ containers })}
              placeholder="container name…"
            />
          )}
          {scopes.includes('checks') && (
            <TagsField label="Checks" values={rule.checks} onChange={(checks) => patch({ checks })} placeholder="check id…" />
          )}
          <TagsField
            label="Never alert on"
            values={rule.exclude}
            onChange={(exclude) => patch({ exclude })}
            placeholder="e.g. *transcode*"
            hint="Exclusions win over the lists above. Useful for things that are meant to peg the CPU."
          />
        </div>

        <div className="flex justify-end gap-2 border-t pt-3">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            loading={saving}
            disabled={!rule.id}
            onClick={async () => {
              setSaving(true);
              await onSave(rule);
              setSaving(false);
            }}
          >
            {isNew ? 'Add rule' : 'Save'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

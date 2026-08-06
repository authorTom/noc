import { useEffect, useState, type ReactNode } from 'react';
import { Save } from 'lucide-react';
import { api } from '../../api/client';
import { Button, Card, CardHeader } from '../../components/ui';
import { FormGrid, NumberField, SelectField, TextField, Toggle } from '../../components/form';
import { formatDuration } from '../../lib/format';
import type { SettingsContext } from './index';
import type { Settings } from '../../api/types';

export function GeneralTab({ ctx }: { ctx: SettingsContext }): ReactNode {
  const { settings, readOnly } = ctx;
  const [server, setServer] = useState(settings.server);
  const [collection, setCollection] = useState(settings.collection);
  const [busy, setBusy] = useState<string | null>(null);

  // Re-sync when another tab's save returns a fresh document.
  useEffect(() => setServer(settings.server), [settings.server]);
  useEffect(() => setCollection(settings.collection), [settings.collection]);

  const dirtyServer = JSON.stringify(server) !== JSON.stringify(settings.server);
  const dirtyCollection = JSON.stringify(collection) !== JSON.stringify(settings.collection);

  const saveServer = async (): Promise<void> => {
    setBusy('server');
    await ctx.save(() => api.updateServer(server), 'Dashboard settings saved');
    setBusy(null);
  };

  const saveCollection = async (): Promise<void> => {
    setBusy('collection');
    await ctx.save(() => api.updateCollection(collection), 'Collection settings saved — collectors restarted');
    setBusy(null);
  };

  return (
    <div className="grid items-start gap-4 xl:grid-cols-2">
      <Card>
        <CardHeader title="Dashboard" subtitle="How NOC presents itself and what it allows" />
        <div className="space-y-3">
          <TextField
            label="Public URL"
            value={server.baseUrl}
            onChange={(baseUrl) => setServer({ ...server, baseUrl })}
            placeholder="http://noc.lan:8080"
            hint="Used for the links in notifications. Without it, alerts arrive with no way back here."
            disabled={readOnly}
          />

          <SelectField
            label="Log level"
            value={server.logLevel}
            onChange={(logLevel) => setServer({ ...server, logLevel })}
            options={[
              { value: 'debug', label: 'debug — verbose, useful when something is wrong' },
              { value: 'info', label: 'info — normal' },
              { value: 'warn', label: 'warn' },
              { value: 'error', label: 'error — quietest' },
            ]}
          />

          <div className="space-y-3 border-t pt-3">
            <Toggle
              label="Read-only mode"
              checked={server.readOnly}
              onChange={(v) => setServer({ ...server, readOnly: v })}
              hint="Hides the start/stop/restart buttons and rejects those API calls. Also locks this settings page, so you will need NOC_READ_ONLY=false to turn it back off."
              disabled={readOnly}
            />
            <Toggle
              label="Trust proxy headers"
              checked={server.trustProxy}
              onChange={(v) => setServer({ ...server, trustProxy: v })}
              hint="Enable only when a reverse proxy you control sits in front, so the login rate limiter sees real client IPs rather than the proxy's."
              disabled={readOnly}
            />
          </div>

          <div className="flex justify-end border-t pt-3">
            <Button
              variant="primary"
              icon={Save}
              loading={busy === 'server'}
              disabled={readOnly || !dirtyServer}
              onClick={() => void saveServer()}
            >
              Save
            </Button>
          </div>
        </div>
      </Card>

      <Card>
        <CardHeader title="Collection and retention" subtitle="How often NOC polls, and how long it keeps the results" />
        <div className="space-y-3">
          <FormGrid>
            <NumberField
              label="Container poll interval"
              value={collection.containerIntervalSec}
              onChange={(v) => setCollection({ ...collection, containerIntervalSec: v })}
              min={5}
              suffix="sec"
              hint="Stats collection costs one Docker API call per running container."
            />
            <NumberField
              label="Host poll interval"
              value={collection.hostIntervalSec}
              onChange={(v) => setCollection({ ...collection, hostIntervalSec: v })}
              min={5}
              suffix="sec"
            />
          </FormGrid>

          <FormGrid>
            <NumberField
              label="Full-resolution history"
              value={collection.retentionRawHours}
              onChange={(v) => setCollection({ ...collection, retentionRawHours: v })}
              min={1}
              suffix="hours"
              hint={`Charts shorter than ${formatDuration(collection.retentionRawHours * 3600)} read every sample.`}
            />
            <NumberField
              label="5-minute rollups"
              value={collection.retentionRollupDays}
              onChange={(v) => setCollection({ ...collection, retentionRollupDays: v })}
              min={1}
              suffix="days"
              hint="What the 7d and 30d charts read."
            />
          </FormGrid>

          <NumberField
            label="Events and alert history"
            value={collection.retentionEventDays}
            onChange={(v) => setCollection({ ...collection, retentionEventDays: v })}
            min={1}
            suffix="days"
          />

          <div className="flex justify-end border-t pt-3">
            <Button
              variant="primary"
              icon={Save}
              loading={busy === 'collection'}
              disabled={readOnly || !dirtyCollection}
              onClick={() => void saveCollection()}
            >
              Save
            </Button>
          </div>
        </div>
      </Card>

      <EnvOwned envOwned={settings.envOwned} />
    </div>
  );
}

/** Values the container owns. Shown so the page is a complete picture. */
function EnvOwned({ envOwned }: { envOwned: Settings['envOwned'] }): ReactNode {
  return (
    <Card className="xl:col-span-2">
      <CardHeader
        title="Set by the environment"
        subtitle="These come from your compose file and cannot be changed from the dashboard"
      />
      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Item label="Listen address" value={`${envOwned.host}:${envOwned.port}`} env="NOC_PORT" />
        <Item label="Username" value={envOwned.username} env="NOC_USERNAME" />
        <Item label="Authentication" value={envOwned.authEnabled ? 'enabled' : 'disabled'} env="NOC_AUTH_ENABLED" />
        <Item label="Password" value="set via hash" env="NOC_PASSWORD_HASH" />
      </dl>
      <p className="subtle mt-3 border-t pt-3 text-[11px] leading-relaxed">
        The listen port is bound at startup, and the login credentials gate access to this page — neither can safely be
        owned by a form inside it.
      </p>
    </Card>
  );
}

function Item({ label, value, env }: { label: string; value: string; env: string }): ReactNode {
  return (
    <div className="rounded-lg border p-2.5">
      <dt className="subtle text-[10px] uppercase tracking-wide">{label}</dt>
      <dd className="mt-0.5 truncate font-mono text-xs font-medium">{value}</dd>
      <dd className="subtle mt-0.5 font-mono text-[10px]">{env}</dd>
    </div>
  );
}

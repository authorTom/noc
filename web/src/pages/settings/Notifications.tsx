import { useEffect, useState, type ReactNode } from 'react';
import { AlertCircle, Bell, MessageSquare, Pencil, Plus, Save, Send, Trash2 } from 'lucide-react';
import { api } from '../../api/client';
import { Button, Card, CardHeader, EmptyState, Modal, StatusBadge, useToast } from '../../components/ui';
import { FormGrid, NumberField, SecretField, SelectField, TextField, Toggle } from '../../components/form';
import { formatRelative } from '../../lib/format';
import { severityTone } from '../../lib/status';
import type { SettingsContext } from './index';
import type { ChannelSettings, ChannelStatus, Severity } from '../../api/types';

function blankChannel(type: 'discord' | 'telegram'): ChannelSettings {
  return type === 'discord'
    ? { type, id: '', enabled: true, webhookUrl: '', minSeverity: 'warning' }
    : { type, id: '', enabled: true, botToken: '', chatId: '', minSeverity: 'critical' };
}

export function NotificationsTab({ ctx }: { ctx: SettingsContext }): ReactNode {
  const { settings, readOnly } = ctx;
  const toast = useToast();
  const [editing, setEditing] = useState<ChannelSettings | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [status, setStatus] = useState<ChannelStatus[]>([]);
  const [testing, setTesting] = useState<string | null>(null);
  const [general, setGeneral] = useState(settings.notifications);

  useEffect(() => setGeneral(settings.notifications), [settings.notifications]);

  const loadStatus = (): void => {
    void api.channels().then(setStatus).catch(() => {});
  };
  useEffect(loadStatus, [settings.notifications.channels]);

  const dirty =
    JSON.stringify({ ...general, channels: [] }) !== JSON.stringify({ ...settings.notifications, channels: [] });

  const sendTest = async (channelId?: string): Promise<void> => {
    setTesting(channelId ?? 'all');
    try {
      const res = await api.testNotification(channelId);
      toast(`Test sent to ${res.sent} channel${res.sent === 1 ? '' : 's'}`, 'ok');
      window.setTimeout(loadStatus, 800);
    } catch (err) {
      toast((err as Error).message, 'crit');
    } finally {
      setTesting(null);
    }
  };

  const remove = async (channel: ChannelSettings): Promise<void> => {
    if (!confirm(`Delete the "${channel.id}" channel? Alerts will stop being delivered there.`)) return;
    await ctx.save(() => api.deleteChannel(channel.id), `Deleted ${channel.id}`);
  };

  const byId = new Map(status.map((s) => [s.id, s]));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="muted text-xs">Where alerts are delivered. Each channel has its own severity floor.</p>
        <div className="flex gap-2">
          {settings.notifications.channels.length > 0 && (
            <Button icon={Send} loading={testing === 'all'} onClick={() => void sendTest()}>
              Test all
            </Button>
          )}
          <Button
            variant="primary"
            icon={Plus}
            disabled={readOnly}
            onClick={() => {
              setEditing(blankChannel('discord'));
              setIsNew(true);
            }}
          >
            Add channel
          </Button>
        </div>
      </div>

      {settings.notifications.channels.length === 0 ? (
        <Card>
          <EmptyState
            icon={MessageSquare}
            title="No notification channels"
            description="Without one, alerts only appear in this dashboard. Add Discord or Telegram to be told when something breaks."
          />
        </Card>
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">
          {settings.notifications.channels.map((c) => {
            const st = byId.get(c.id);
            return (
              <Card key={c.id}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2 text-sm font-medium capitalize">
                      {c.type}
                      <span className="subtle font-mono text-[11px] normal-case">{c.id}</span>
                      {!c.enabled && <StatusBadge tone="idle" label="disabled" />}
                      <StatusBadge tone={severityTone(c.minSeverity)} label={`≥ ${c.minSeverity}`} />
                    </p>
                    <p className="subtle mt-1 text-[11px]">
                      {c.secretSet ? 'Credentials stored' : 'No credentials set'}
                      {st && ` · ${st.sentCount} sent · ${st.failedCount} failed`}
                      {st?.lastSentAt ? ` · last ${formatRelative(st.lastSentAt)}` : ''}
                    </p>
                    {st?.lastError && (
                      <p className="mt-1 flex items-start gap-1 text-[11px] text-[var(--color-crit)]">
                        <AlertCircle size={11} className="mt-px shrink-0" aria-hidden />
                        {st.lastError}
                      </p>
                    )}
                  </div>
                  <div className="flex shrink-0 gap-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={Send}
                      loading={testing === c.id}
                      onClick={() => void sendTest(c.id)}
                      title="Send a test notification"
                    />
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
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <Card>
        <CardHeader title="Delivery behaviour" icon={Bell} subtitle="Applies to every channel" />
        <div className="space-y-3">
          <Toggle
            label="Notifications enabled"
            checked={general.enabled}
            onChange={(v) => setGeneral({ ...general, enabled: v })}
            hint="Master switch. Alerts still appear in the dashboard when off."
            disabled={readOnly}
          />
          <Toggle
            label="Notify when an alert resolves"
            checked={general.notifyOnResolve}
            onChange={(v) => setGeneral({ ...general, notifyOnResolve: v })}
            disabled={readOnly}
          />
          <NumberField
            label="Repeat while still firing"
            value={general.reNotifyMinutes}
            onChange={(v) => setGeneral({ ...general, reNotifyMinutes: v })}
            min={0}
            suffix="min"
            hint="0 disables reminders. Acknowledging an alert also stops them."
          />

          <div className="space-y-3 border-t pt-3">
            <Toggle
              label="Quiet hours"
              checked={general.quietHours.enabled}
              onChange={(v) => setGeneral({ ...general, quietHours: { ...general.quietHours, enabled: v } })}
              hint="Hold back notifications overnight, except those severe enough to break through."
              disabled={readOnly}
            />
            {general.quietHours.enabled && (
              <FormGrid>
                <TextField
                  label="From"
                  value={general.quietHours.start}
                  onChange={(start) => setGeneral({ ...general, quietHours: { ...general.quietHours, start } })}
                  placeholder="23:00"
                  hint="24-hour HH:MM, in the container's timezone."
                />
                <TextField
                  label="Until"
                  value={general.quietHours.end}
                  onChange={(end) => setGeneral({ ...general, quietHours: { ...general.quietHours, end } })}
                  placeholder="07:00"
                />
                <SelectField
                  label="Still notify at or above"
                  value={general.quietHours.allowSeverity}
                  onChange={(allowSeverity: Severity) =>
                    setGeneral({ ...general, quietHours: { ...general.quietHours, allowSeverity } })
                  }
                  options={[
                    { value: 'info', label: 'info — nothing is held back' },
                    { value: 'warning', label: 'warning and above' },
                    { value: 'critical', label: 'critical only' },
                  ]}
                  className="sm:col-span-2"
                />
              </FormGrid>
            )}
          </div>

          <div className="flex justify-end border-t pt-3">
            <Button
              variant="primary"
              icon={Save}
              disabled={readOnly || !dirty}
              onClick={() =>
                void ctx.save(
                  () =>
                    api.updateNotifications({
                      enabled: general.enabled,
                      notifyOnResolve: general.notifyOnResolve,
                      reNotifyMinutes: general.reNotifyMinutes,
                      quietHours: general.quietHours,
                    }),
                  'Notification settings saved',
                )
              }
            >
              Save
            </Button>
          </div>
        </div>
      </Card>

      {editing && (
        <ChannelModal
          channel={editing}
          isNew={isNew}
          onClose={() => setEditing(null)}
          onSave={async (channel) => {
            const ok = await ctx.save(
              () => (isNew ? api.createChannel(channel) : api.updateChannel(editing.id, channel)),
              isNew ? `Added ${channel.id}` : `Saved ${channel.id}`,
            );
            if (ok) setEditing(null);
          }}
        />
      )}
    </div>
  );
}

function ChannelModal({
  channel: initial,
  isNew,
  onClose,
  onSave,
}: {
  channel: ChannelSettings;
  isNew: boolean;
  onClose: () => void;
  onSave: (channel: ChannelSettings) => Promise<void>;
}): ReactNode {
  const [channel, setChannel] = useState(initial);
  const [saving, setSaving] = useState(false);

  const changeType = (type: 'discord' | 'telegram'): void => {
    setChannel({ ...blankChannel(type), id: channel.id, enabled: channel.enabled });
  };

  const patch = (p: Partial<ChannelSettings>): void => setChannel((c) => ({ ...c, ...p }) as ChannelSettings);

  const valid =
    channel.id && (channel.type === 'discord' ? !!channel.webhookUrl : !!channel.botToken && !!channel.chatId);

  return (
    <Modal open onClose={onClose} title={isNew ? 'Add notification channel' : `Edit ${initial.id}`}>
      <div className="space-y-4">
        <FormGrid>
          <TextField
            label="ID"
            value={channel.id}
            onChange={(id) => patch({ id })}
            required
            disabled={!isNew}
            placeholder="discord-alerts"
          />
          <SelectField
            label="Type"
            value={channel.type}
            onChange={changeType}
            options={[
              { value: 'discord', label: 'Discord webhook' },
              { value: 'telegram', label: 'Telegram bot' },
            ]}
          />
        </FormGrid>

        <Toggle label="Enabled" checked={channel.enabled} onChange={(v) => patch({ enabled: v })} />

        {channel.type === 'discord' ? (
          <>
            <SecretField
              label="Webhook URL"
              value={channel.webhookUrl}
              isSet={!!channel.secretSet}
              onChange={(webhookUrl) => patch({ webhookUrl })}
              required
              placeholder="https://discord.com/api/webhooks/…"
              hint="Server Settings → Integrations → Webhooks → New Webhook."
            />
            <TextField
              label="Mention on critical (optional)"
              value={channel.mention ?? ''}
              onChange={(mention) => patch({ mention: mention || undefined })}
              placeholder="<@&123456789012345678>"
              hint="A role or user mention, used only for critical alerts. Paste the raw mention string."
            />
          </>
        ) : (
          <>
            <SecretField
              label="Bot token"
              value={channel.botToken}
              isSet={!!channel.secretSet}
              onChange={(botToken) => patch({ botToken })}
              required
              placeholder="123456:ABC-DEF…"
              hint="Message @BotFather on Telegram to create a bot."
            />
            <TextField
              label="Chat ID"
              value={channel.chatId}
              onChange={(chatId) => patch({ chatId })}
              required
              placeholder="-1001234567890"
              hint="Message your bot once, then read it from api.telegram.org/bot<TOKEN>/getUpdates."
            />
            <NumberField
              label="Topic ID (optional)"
              value={channel.messageThreadId ?? 0}
              onChange={(v) => patch({ messageThreadId: v || undefined })}
              min={0}
              hint="For posting into a specific topic in a supergroup. 0 for none."
            />
          </>
        )}

        <SelectField
          label="Send alerts at or above"
          value={channel.minSeverity}
          onChange={(minSeverity: Severity) => patch({ minSeverity })}
          options={[
            { value: 'info', label: 'info — everything' },
            { value: 'warning', label: 'warning and critical' },
            { value: 'critical', label: 'critical only' },
          ]}
          hint="A common split is Discord for warnings and Telegram for critical, so your phone only buzzes when it matters."
        />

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
              await onSave(channel);
              setSaving(false);
            }}
          >
            {isNew ? 'Add channel' : 'Save'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import clsx from 'clsx';
import { AlertTriangle, Bell, Boxes, Database, Radio, Server, SlidersHorizontal } from 'lucide-react';
import { api } from '../../api/client';
import { Card, Skeleton, useToast } from '../../components/ui';
import { useDocumentTitle } from '../../lib/router';
import type { Settings as SettingsData } from '../../api/types';
import { GeneralTab } from './General';
import { DockerHostsTab } from './DockerHosts';
import { ChecksTab } from './Checks';
import { NotificationsTab } from './Notifications';
import { RulesTab } from './Rules';
import { AdvancedTab } from './Advanced';

const TABS = [
  { id: 'general', label: 'General', icon: SlidersHorizontal },
  { id: 'hosts', label: 'Docker hosts', icon: Server },
  { id: 'checks', label: 'Checks', icon: Radio },
  { id: 'notifications', label: 'Notifications', icon: Bell },
  { id: 'rules', label: 'Alert rules', icon: Boxes },
  { id: 'advanced', label: 'Backup & access', icon: Database },
] as const;

type TabId = (typeof TABS)[number]['id'];

/** Shared by every tab: current settings plus a saver that reports errors once. */
export interface SettingsContext {
  settings: SettingsData;
  readOnly: boolean;
  /** Runs a mutation, applies the returned settings, and toasts the outcome. */
  save: (fn: () => Promise<SettingsData>, successMessage: string) => Promise<boolean>;
  reload: () => Promise<void>;
}

export function Settings({ authEnabled }: { authEnabled: boolean }): ReactNode {
  useDocumentTitle('Settings');
  const toast = useToast();
  const [settings, setSettings] = useState<SettingsData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<TabId>('general');

  const reload = useCallback(async () => {
    try {
      setSettings(await api.settings());
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const save = useCallback(
    async (fn: () => Promise<SettingsData>, successMessage: string): Promise<boolean> => {
      try {
        setSettings(await fn());
        toast(successMessage, 'ok');
        return true;
      } catch (err) {
        toast((err as Error).message, 'crit');
        return false;
      }
    },
    [toast],
  );

  if (error) {
    return (
      <Card>
        <p className="text-sm text-[var(--color-crit)]">Could not load settings: {error}</p>
      </Card>
    );
  }

  if (!settings) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  const ctx: SettingsContext = { settings, readOnly: settings.readOnly, save, reload };

  return (
    <div className="space-y-4">
      <header>
        <h1 className="text-xl font-semibold tracking-tight">Settings</h1>
        <p className="muted mt-0.5 text-xs">
          Changes apply immediately — collectors, checks and notifiers restart in place, with no container restart.
        </p>
      </header>

      {settings.readOnly && (
        <div className="flex items-start gap-2 rounded-lg bg-[color-mix(in_srgb,var(--color-warn)_14%,transparent)] px-3 py-2 text-xs">
          <AlertTriangle size={14} className="mt-px shrink-0 text-[var(--color-warn)]" aria-hidden />
          <p>
            Read-only mode is on, so settings cannot be changed here. Set <code className="font-mono">NOC_READ_ONLY=false</code>{' '}
            and restart to edit them.
          </p>
        </div>
      )}

      <div className="-mx-1 overflow-x-auto">
        <div className="mx-1 flex min-w-max gap-1 border-b" role="tablist">
          {TABS.map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => setTab(t.id)}
              className={clsx(
                '-mb-px flex items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2 text-sm transition',
                tab === t.id
                  ? 'border-[var(--color-accent)] font-medium text-[var(--color-accent)]'
                  : 'muted border-transparent hover:text-[var(--fg)]',
              )}
            >
              <t.icon size={14} aria-hidden />
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {tab === 'general' && <GeneralTab ctx={ctx} />}
      {tab === 'hosts' && <DockerHostsTab ctx={ctx} />}
      {tab === 'checks' && <ChecksTab ctx={ctx} />}
      {tab === 'notifications' && <NotificationsTab ctx={ctx} />}
      {tab === 'rules' && <RulesTab ctx={ctx} />}
      {tab === 'advanced' && <AdvancedTab ctx={ctx} authEnabled={authEnabled} />}
    </div>
  );
}

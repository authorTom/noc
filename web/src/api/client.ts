import type {
  Alert,
  AppConfig,
  ChannelStatus,
  CheckState,
  ContainerSummary,
  DockerHostState,
  NotificationLogEntry,
  SeriesResponse,
  ChannelSettings,
  CheckSettings,
  DockerHostSettings,
  HostTestResult,
  RuleSettings,
  Settings,
  Silence,
  Snapshot,
  SystemEvent,
} from './types';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: 'same-origin',
    headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
    ...init,
  });

  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      /* non-JSON error body */
    }
    throw new ApiError(message, res.status);
  }

  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

const post = <T>(path: string, body?: unknown): Promise<T> =>
  request<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) });

export const api = {
  login: (username: string, password: string) =>
    post<{ username: string }>('/api/auth/login', { username, password }),
  logout: () => post<{ ok: boolean }>('/api/auth/logout'),
  me: () => request<{ username: string; authEnabled: boolean; readOnly: boolean }>('/api/auth/me'),
  changePassword: (currentPassword: string, newPassword: string) =>
    post<{ ok: boolean }>('/api/auth/password', { currentPassword, newPassword }),

  overview: () => request<Snapshot>('/api/overview'),
  hosts: () => request<DockerHostState[]>('/api/hosts'),
  containers: () => request<ContainerSummary[]>('/api/containers'),
  container: (hostId: string, id: string) =>
    request<ContainerSummary>(`/api/containers/${encodeURIComponent(hostId)}/${encodeURIComponent(id)}`),
  containerLogs: (hostId: string, id: string, tail = 200) =>
    request<{ logs: string; tail: number }>(
      `/api/containers/${encodeURIComponent(hostId)}/${encodeURIComponent(id)}/logs?tail=${tail}`,
    ),
  containerAction: (hostId: string, id: string, action: string) =>
    post<{ ok: boolean; action: string }>(
      `/api/containers/${encodeURIComponent(hostId)}/${encodeURIComponent(id)}/${action}`,
    ),

  series: (entityType: string, entityId: string, metrics: string[], range: string, maxPoints = 400) =>
    request<SeriesResponse>(
      `/api/metrics/series?entityType=${entityType}&entityId=${encodeURIComponent(entityId)}` +
        `&metrics=${encodeURIComponent(metrics.join(','))}&range=${range}&maxPoints=${maxPoints}`,
    ),

  checks: () => request<CheckState[]>('/api/checks'),
  runCheck: (id: string) => post<CheckState>(`/api/checks/${encodeURIComponent(id)}/run`),
  checkResults: (id: string, limit = 100) =>
    request<Array<{ ts: number; ok: number; latencyMs: number | null; statusCode: number | null; message: string }>>(
      `/api/checks/${encodeURIComponent(id)}/results?limit=${limit}`,
    ),

  alerts: () => request<Alert[]>('/api/alerts'),
  alertHistory: (limit = 100, offset = 0, includeActive = false) =>
    request<Alert[]>(`/api/alerts/history?limit=${limit}&offset=${offset}&includeActive=${includeActive}`),
  acknowledgeAlert: (fingerprint: string) =>
    post<Alert>(`/api/alerts/${encodeURIComponent(fingerprint)}/acknowledge`),
  dismissAlert: (fingerprint: string) =>
    post<{ ok: boolean }>(`/api/alerts/${encodeURIComponent(fingerprint)}/dismiss`),

  silences: () => request<Silence[]>('/api/silences'),
  addSilence: (pattern: string, reason: string, durationMinutes: number) =>
    post<Silence[]>('/api/silences', { pattern, reason, durationMinutes }),
  removeSilence: (id: number) => request<{ ok: boolean }>(`/api/silences/${id}`, { method: 'DELETE' }),

  events: (limit = 100, source?: string) =>
    request<SystemEvent[]>(`/api/events?limit=${limit}${source ? `&source=${source}` : ''}`),

  channels: () => request<ChannelStatus[]>('/api/notifications/channels'),
  notificationLog: (limit = 50) => request<NotificationLogEntry[]>(`/api/notifications/log?limit=${limit}`),
  testNotification: (channelId?: string) =>
    post<{ ok: boolean; sent: number }>('/api/notifications/test', { channelId }),

  config: () => request<AppConfig>('/api/config'),

  // ---- Settings (live-editable configuration) ----------------------------

  settings: () => request<Settings>('/api/settings'),

  updateServer: (patch: Partial<Settings['server']>) =>
    request<Settings>('/api/settings/server', { method: 'PUT', body: JSON.stringify(patch) }),
  updateCollection: (value: Settings['collection']) =>
    request<Settings>('/api/settings/collection', { method: 'PUT', body: JSON.stringify(value) }),
  updateNotifications: (patch: Partial<Omit<Settings['notifications'], 'channels'>>) =>
    request<Settings>('/api/settings/notifications', { method: 'PUT', body: JSON.stringify(patch) }),

  createHost: (host: DockerHostSettings) =>
    request<Settings>('/api/settings/docker-hosts', { method: 'POST', body: JSON.stringify(host) }),
  updateHost: (id: string, host: DockerHostSettings) =>
    request<Settings>(`/api/settings/docker-hosts/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(host),
    }),
  deleteHost: (id: string) =>
    request<Settings>(`/api/settings/docker-hosts/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  testHost: (host: DockerHostSettings) =>
    request<HostTestResult>('/api/settings/docker-hosts/test', { method: 'POST', body: JSON.stringify(host) }),

  createCheck: (check: CheckSettings) =>
    request<Settings>('/api/settings/checks', { method: 'POST', body: JSON.stringify(check) }),
  updateCheck: (id: string, check: CheckSettings) =>
    request<Settings>(`/api/settings/checks/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(check) }),
  deleteCheck: (id: string) =>
    request<Settings>(`/api/settings/checks/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  createChannel: (channel: ChannelSettings) =>
    request<Settings>('/api/settings/channels', { method: 'POST', body: JSON.stringify(channel) }),
  updateChannel: (id: string, channel: ChannelSettings) =>
    request<Settings>(`/api/settings/channels/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(channel),
    }),
  deleteChannel: (id: string) =>
    request<Settings>(`/api/settings/channels/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  createRule: (rule: RuleSettings) =>
    request<Settings>('/api/settings/rules', { method: 'POST', body: JSON.stringify(rule) }),
  updateRule: (id: string, rule: RuleSettings) =>
    request<Settings>(`/api/settings/rules/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(rule) }),
  deleteRule: (id: string) =>
    request<Settings>(`/api/settings/rules/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  reloadSettingsFromFile: () => post<Settings>('/api/settings/reload-from-file'),
  exportUrl: (includeSecrets: boolean) => `/api/settings/export?secrets=${includeSecrets}`,
};

import type { Severity } from '../../config.ts';
import type { Alert } from '../../types.ts';

export type NotificationKind = 'firing' | 'resolved' | 'test';

export interface NotificationMessage {
  kind: NotificationKind;
  severity: Severity;
  title: string;
  description: string;
  /** Rendered as name/value pairs by channels that support it. */
  fields: Array<{ name: string; value: string; inline?: boolean }>;
  /** Deep link back into the dashboard, when baseUrl is configured. */
  url: string | null;
  timestamp: number;
  alert: Alert | null;
}

export interface Notifier {
  readonly id: string;
  readonly type: string;
  readonly minSeverity: Severity;
  send(msg: NotificationMessage): Promise<void>;
}

export const SEVERITY_EMOJI: Record<Severity, string> = {
  info: 'ℹ️',
  warning: '⚠️',
  critical: '🔴',
};

export const SEVERITY_COLOR: Record<Severity, number> = {
  info: 0x38bdf8,
  warning: 0xf59e0b,
  critical: 0xef4444,
};

export const RESOLVED_COLOR = 0x22c55e;

/**
 * POSTs with retry on 429 and 5xx. Home-lab networks and Discord rate limits
 * both produce transient failures that a couple of retries absorb.
 */
export async function postWithRetry(
  url: string,
  init: RequestInit,
  attempts = 3,
  timeoutMs = 10_000,
): Promise<void> {
  let lastError = '';

  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      if (res.ok) return;

      const body = await res.text().catch(() => '');
      lastError = `HTTP ${res.status}${body ? `: ${body.slice(0, 200)}` : ''}`;

      // 4xx other than rate limiting means the config is wrong — retrying won't help.
      if (res.status !== 429 && res.status < 500) throw new Error(lastError);

      const retryAfter = Number(res.headers.get('retry-after'));
      const delay = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 2 ** attempt * 500;
      if (attempt < attempts) await new Promise((r) => setTimeout(r, Math.min(delay, 30_000)));
    } catch (err) {
      lastError = (err as Error).message;
      if (attempt === attempts) break;
      await new Promise((r) => setTimeout(r, 2 ** attempt * 500));
    }
  }

  throw new Error(lastError || 'notification failed');
}

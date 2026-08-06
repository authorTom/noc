import { SEVERITY_RANK, type Config, type Severity } from '../../config.ts';
import { createLogger } from '../../util/logger.ts';
import type { DB } from '../../db/index.ts';
import { DiscordNotifier } from './discord.ts';
import { TelegramNotifier } from './telegram.ts';
import type { NotificationMessage, Notifier } from './types.ts';

export type { NotificationMessage, Notifier } from './types.ts';

const log = createLogger('notify');

export interface ChannelStatus {
  id: string;
  type: string;
  enabled: boolean;
  minSeverity: Severity;
  configured: boolean;
  lastError: string | null;
  lastSentAt: number | null;
  sentCount: number;
  failedCount: number;
}

/**
 * Fans a notification out to every channel whose severity floor it clears,
 * applying quiet hours and recording the outcome for the Settings page.
 */
export class NotificationDispatcher {
  private notifiers: Notifier[] = [];
  private status = new Map<string, ChannelStatus>();

  constructor(
    private readonly cfg: Config,
    private readonly db: DB,
  ) {
    for (const ch of cfg.notifications.channels) {
      const base: ChannelStatus = {
        id: ch.id,
        type: ch.type,
        enabled: ch.enabled,
        minSeverity: ch.minSeverity,
        configured: false,
        lastError: null,
        lastSentAt: null,
        sentCount: 0,
        failedCount: 0,
      };

      if (!ch.enabled) {
        this.status.set(ch.id, base);
        continue;
      }

      try {
        const notifier =
          ch.type === 'discord'
            ? new DiscordNotifier(ch.id, ch.webhookUrl, ch.minSeverity, ch.mention)
            : new TelegramNotifier(ch.id, ch.botToken, ch.chatId, ch.minSeverity, ch.messageThreadId);
        this.notifiers.push(notifier);
        this.status.set(ch.id, { ...base, configured: true });
      } catch (err) {
        // A misconfigured channel must not stop the others from working.
        log.warn(`channel "${ch.id}" disabled: ${(err as Error).message}`);
        this.status.set(ch.id, { ...base, lastError: (err as Error).message });
      }
    }

    if (this.notifiers.length === 0) {
      log.warn('no notification channels configured — alerts will only appear in the dashboard');
    } else {
      log.info(`notification channels: ${this.notifiers.map((n) => `${n.id} (${n.type})`).join(', ')}`);
    }
  }

  getStatus(): ChannelStatus[] {
    return [...this.status.values()];
  }

  hasChannel(id: string): boolean {
    return this.notifiers.some((n) => n.id === id);
  }

  /** Sends to all eligible channels. Returns how many succeeded. */
  async dispatch(msg: NotificationMessage): Promise<number> {
    if (!this.cfg.notifications.enabled) return 0;

    const targets = this.notifiers.filter((n) => {
      if (msg.kind === 'test') return true;
      if (SEVERITY_RANK[msg.severity] < SEVERITY_RANK[n.minSeverity]) return false;
      return !this.suppressedByQuietHours(msg.severity);
    });

    if (targets.length === 0) return 0;

    const results = await Promise.allSettled(targets.map((n) => this.sendVia(n, msg)));
    return results.filter((r) => r.status === 'fulfilled').length;
  }

  /** Sends to one named channel — used by the "send test" button. */
  async dispatchTo(channelId: string, msg: NotificationMessage): Promise<void> {
    const notifier = this.notifiers.find((n) => n.id === channelId);
    if (!notifier) throw new Error(`No configured channel with id "${channelId}"`);
    await this.sendVia(notifier, msg);
  }

  private async sendVia(notifier: Notifier, msg: NotificationMessage): Promise<void> {
    const status = this.status.get(notifier.id);
    try {
      await notifier.send(msg);
      if (status) {
        status.lastSentAt = Date.now();
        status.sentCount++;
        status.lastError = null;
      }
      this.logResult(notifier, msg, true, null);
    } catch (err) {
      const message = (err as Error).message;
      if (status) {
        status.failedCount++;
        status.lastError = message;
      }
      log.error(`channel "${notifier.id}" failed: ${message}`);
      this.logResult(notifier, msg, false, message);
      throw err;
    }
  }

  private logResult(notifier: Notifier, msg: NotificationMessage, ok: boolean, error: string | null): void {
    try {
      this.db
        .prepare(
          `INSERT INTO notification_log (ts, channel_id, channel_type, fingerprint, kind, ok, error)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(Date.now(), notifier.id, notifier.type, msg.alert?.fingerprint ?? null, msg.kind, ok ? 1 : 0, error);
    } catch {
      /* logging must never break delivery */
    }
  }

  /** True when the alert falls inside quiet hours and isn't severe enough to break through. */
  private suppressedByQuietHours(severity: Severity): boolean {
    const qh = this.cfg.notifications.quietHours;
    if (!qh.enabled) return false;
    if (SEVERITY_RANK[severity] >= SEVERITY_RANK[qh.allowSeverity]) return false;

    const now = new Date();
    const minutes = now.getHours() * 60 + now.getMinutes();
    const start = parseHm(qh.start);
    const end = parseHm(qh.end);
    if (start === end) return false;
    // Windows that cross midnight (e.g. 23:00 -> 07:00) invert the comparison.
    return start < end ? minutes >= start && minutes < end : minutes >= start || minutes < end;
  }
}

function parseHm(value: string): number {
  const [h, m] = value.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

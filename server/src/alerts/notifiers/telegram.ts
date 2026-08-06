import type { Severity } from '../../config.ts';
import { postWithRetry, SEVERITY_EMOJI, type NotificationMessage, type Notifier } from './types.ts';

const MAX_MESSAGE = 4000;

export class TelegramNotifier implements Notifier {
  readonly type = 'telegram';

  constructor(
    readonly id: string,
    private readonly botToken: string,
    private readonly chatId: string,
    readonly minSeverity: Severity,
    private readonly messageThreadId?: number,
  ) {
    if (!botToken) throw new Error(`Telegram channel "${id}" has no botToken`);
    if (!chatId) throw new Error(`Telegram channel "${id}" has no chatId`);
  }

  async send(msg: NotificationMessage): Promise<void> {
    const resolved = msg.kind === 'resolved';
    const emoji = resolved ? '✅' : SEVERITY_EMOJI[msg.severity];

    const lines = [`${emoji} <b>${escapeHtml(msg.title)}</b>`, ''];
    if (msg.description) lines.push(escapeHtml(msg.description), '');
    for (const f of msg.fields) {
      lines.push(`<b>${escapeHtml(f.name)}:</b> ${escapeHtml(f.value || '—')}`);
    }
    if (msg.url) {
      lines.push('', `<a href="${escapeHtml(msg.url)}">Open in NOC</a>`);
    }

    const text = truncate(lines.join('\n').trim(), MAX_MESSAGE);

    await postWithRetry(`https://api.telegram.org/bot${this.botToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: this.chatId,
        text,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        message_thread_id: this.messageThreadId,
        // Non-critical alerts arrive without a sound.
        disable_notification: resolved || msg.severity !== 'critical',
      }),
    });
  }
}

/** Telegram's HTML parse mode only needs these three escaped. */
function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function truncate(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

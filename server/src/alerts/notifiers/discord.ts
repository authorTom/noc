import type { Severity } from '../../config.ts';
import {
  postWithRetry,
  RESOLVED_COLOR,
  SEVERITY_COLOR,
  SEVERITY_EMOJI,
  type NotificationMessage,
  type Notifier,
} from './types.ts';

/** Discord caps embed descriptions at 4096 chars and field values at 1024. */
const MAX_DESCRIPTION = 4000;
const MAX_FIELD_VALUE = 1000;

export class DiscordNotifier implements Notifier {
  readonly type = 'discord';

  constructor(
    readonly id: string,
    private readonly webhookUrl: string,
    readonly minSeverity: Severity,
    private readonly mention?: string,
  ) {
    if (!webhookUrl) throw new Error(`Discord channel "${id}" has no webhookUrl`);
  }

  async send(msg: NotificationMessage): Promise<void> {
    const resolved = msg.kind === 'resolved';
    const emoji = resolved ? '✅' : SEVERITY_EMOJI[msg.severity];
    const color = resolved ? RESOLVED_COLOR : SEVERITY_COLOR[msg.severity];

    const embed: Record<string, unknown> = {
      title: `${emoji} ${truncate(msg.title, 240)}`,
      description: truncate(msg.description, MAX_DESCRIPTION),
      color,
      timestamp: new Date(msg.timestamp).toISOString(),
      footer: { text: resolved ? 'Resolved' : `${msg.severity.toUpperCase()} · NOC` },
    };
    if (msg.url) embed.url = msg.url;
    if (msg.fields.length > 0) {
      embed.fields = msg.fields.slice(0, 25).map((f) => ({
        name: truncate(f.name, 240),
        value: truncate(f.value || '—', MAX_FIELD_VALUE),
        inline: f.inline ?? true,
      }));
    }

    // Ping only for things that actually need a human right now.
    const shouldMention = !!this.mention && !resolved && msg.severity === 'critical';

    await postWithRetry(this.webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'NOC',
        content: shouldMention ? this.mention : undefined,
        embeds: [embed],
        allowed_mentions: shouldMention ? undefined : { parse: [] },
      }),
    });
  }
}

function truncate(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

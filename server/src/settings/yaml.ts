import { stringify } from 'yaml';
import { SECRET_MASK } from '../util/crypto.ts';
import type { Config } from '../config.ts';

/**
 * Renders the live configuration back to a `noc.yml` you can commit.
 *
 * Secrets are replaced with `${ENV_VAR}` references rather than written out —
 * the whole point of exporting is to put the file in git, and a file with a
 * live Discord webhook in it is a file that leaks the moment the repo is
 * shared. The header explains how to supply them.
 */
export function exportConfigYaml(cfg: Config, opts: { includeSecrets: boolean }): string {
  const doc: Record<string, unknown> = {
    server: {
      port: cfg.server.port,
      host: cfg.server.host,
      baseUrl: cfg.server.baseUrl,
      trustProxy: cfg.server.trustProxy,
      logLevel: cfg.server.logLevel,
      readOnly: cfg.server.readOnly,
    },
    collection: cfg.collection,
    dockerHosts: cfg.dockerHosts.map((h) => ({
      ...h,
      metrics:
        h.metrics.provider === 'node-exporter' && h.metrics.password
          ? { ...h.metrics, password: opts.includeSecrets ? h.metrics.password : '${NODE_EXPORTER_PASSWORD}' }
          : h.metrics,
    })),
    checks: cfg.checks.map((c) => {
      if (c.type !== 'http' || Object.keys(c.headers).length === 0) return c;
      if (opts.includeSecrets) return c;
      return {
        ...c,
        headers: Object.fromEntries(Object.keys(c.headers).map((k) => [k, `\${${envName(k)}}`])),
      };
    }),
    notifications: {
      enabled: cfg.notifications.enabled,
      reNotifyMinutes: cfg.notifications.reNotifyMinutes,
      notifyOnResolve: cfg.notifications.notifyOnResolve,
      quietHours: cfg.notifications.quietHours,
      channels: cfg.notifications.channels.map((ch) => {
        if (ch.type === 'discord') {
          return {
            ...ch,
            webhookUrl: opts.includeSecrets ? ch.webhookUrl : '${DISCORD_WEBHOOK_URL}',
          };
        }
        return {
          ...ch,
          botToken: opts.includeSecrets ? ch.botToken : '${TELEGRAM_BOT_TOKEN}',
          chatId: opts.includeSecrets ? ch.chatId : '${TELEGRAM_CHAT_ID}',
        };
      }),
    },
    alerts: { rules: cfg.alerts.rules },
  };

  const header = opts.includeSecrets
    ? [
        '# NOC configuration — exported WITH SECRETS.',
        '#',
        '# This file contains live webhook URLs and tokens. Do not commit it.',
        `# Exported ${new Date().toISOString()}`,
      ]
    : [
        '# NOC configuration — exported from the running dashboard.',
        '#',
        '# Secrets are written as ${ENV_VAR} references, not values, so this file',
        '# is safe to commit. Supply the referenced variables in your .env.',
        '#',
        '# Note: once NOC has seeded its database on first run, this file is no',
        '# longer read. Use Settings -> Reload from file to apply it again.',
        `# Exported ${new Date().toISOString()}`,
      ];

  return `${header.join('\n')}\n\n${stringify(doc, { lineWidth: 100 })}`;
}

/** "Authorization" -> "AUTHORIZATION", "X-Api-Key" -> "X_API_KEY". */
function envName(header: string): string {
  return header.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
}

export { SECRET_MASK };

import { globMatch, type Config, type RuleConfig, type Severity } from '../config.ts';
import { bus } from '../events/bus.ts';
import { every } from '../util/async.ts';
import { createLogger } from '../util/logger.ts';
import { formatBytes, formatDuration } from '../util/format.ts';
import { rows, type DB, type SqlParam } from '../db/index.ts';
import type { NotificationDispatcher, NotificationMessage } from './notifiers/index.ts';
import type { Alert, CheckState, ContainerSummary, DockerHostState } from '../types.ts';

const log = createLogger('alerts');

/** How far back `container_restarts` looks when counting restarts. */
const RESTART_WINDOW_MS = 10 * 60_000;

/** Upper bound on how long the engine waits for collectors before evaluating. */
const WARMUP_GRACE_MS = 60_000;

interface Candidate {
  fingerprint: string;
  rule: RuleConfig;
  entityType: Alert['entityType'];
  entityId: string;
  entityLabel: string;
  hostId: string | null;
  title: string;
  description: string;
  value: number | null;
}

interface EvaluationInput {
  hosts: DockerHostState[];
  containers: ContainerSummary[];
  checks: CheckState[];
}

export class AlertEngine {
  /** Open alerts by fingerprint — mirrors the unresolved rows in `alerts`. */
  private open = new Map<string, Alert>();
  /** When a condition first became true, for rules with a `forSec` delay. */
  private pendingSince = new Map<string, number>();
  /** Rolling restart timestamps per container, for restart-loop detection. */
  private restartHistory = new Map<string, number[]>();
  private lastRestartCount = new Map<string, number>();
  private abort = new AbortController();
  private getInput: () => EvaluationInput = () => ({ hosts: [], containers: [], checks: [] });
  /**
   * Alerts restored from disk must not be resolved before the collectors have
   * reported. Without this gate a restart resolves every open alert on the
   * first tick (everything still reads "unknown") and re-fires it moments
   * later — a spurious resolved-then-firing pair in every notification channel.
   */
  private warmedUp = false;
  private startedAt = 0;

  constructor(
    private readonly cfg: Config,
    private readonly db: DB,
    private readonly dispatcher: NotificationDispatcher,
  ) {
    this.restoreOpenAlerts();
  }

  start(source: () => EvaluationInput): void {
    this.getInput = source;
    this.startedAt = Date.now();
    // Evaluate slightly faster than the collectors so `forSec` is honoured tightly.
    const interval = Math.max(5, Math.min(this.cfg.collection.containerIntervalSec, 15)) * 1000;
    every(
      interval,
      this.abort.signal,
      () => this.evaluate(),
      (e) => log.error('evaluation failed', e),
    );
    log.info(`alert engine running with ${this.cfg.alerts.rules.filter((r) => r.enabled).length} enabled rule(s)`);
  }

  stop(): void {
    this.abort.abort();
  }

  getActive(): Alert[] {
    return [...this.open.values()].sort((a, b) => {
      const rank = { critical: 0, warning: 1, info: 2 } as const;
      if (rank[a.severity] !== rank[b.severity]) return rank[a.severity] - rank[b.severity];
      return b.startedAt - a.startedAt;
    });
  }

  getHistory(limit: number, offset: number, includeActive: boolean): Alert[] {
    const where = includeActive ? '' : 'WHERE resolved_at IS NOT NULL';
    return rows<AlertRow>(
      this.db,
      `SELECT * FROM alerts ${where} ORDER BY started_at DESC LIMIT ? OFFSET ?`,
      limit,
      offset,
    ).map(rowToAlert);
  }

  acknowledge(fingerprint: string): Alert | null {
    const alert = this.open.get(fingerprint);
    if (!alert) return null;
    alert.acknowledgedAt = Date.now();
    this.db
      .prepare('UPDATE alerts SET acknowledged_at = ? WHERE fingerprint = ? AND resolved_at IS NULL')
      .run(alert.acknowledgedAt, fingerprint);
    bus.publish({ type: 'alert', data: alert });
    return alert;
  }

  /** Force-resolves an alert. It re-fires if the condition is still true next tick. */
  dismiss(fingerprint: string): boolean {
    const alert = this.open.get(fingerprint);
    if (!alert) return false;
    this.resolveAlert(alert, Date.now(), false);
    return true;
  }

  addSilence(pattern: string, reason: string, durationMinutes: number): void {
    const now = Date.now();
    this.db
      .prepare('INSERT INTO silences (pattern, reason, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .run(pattern, reason, now, now + durationMinutes * 60_000);
  }

  getSilences(): Array<{ id: number; pattern: string; reason: string | null; createdAt: number; expiresAt: number }> {
    const found = rows<{ id: number; pattern: string; reason: string | null; created_at: number; expires_at: number }>(
      this.db,
      'SELECT id, pattern, reason, created_at, expires_at FROM silences WHERE expires_at > ? ORDER BY expires_at',
      Date.now(),
    );
    return found.map((r) => ({
      id: r.id,
      pattern: r.pattern,
      reason: r.reason,
      createdAt: r.created_at,
      expiresAt: r.expires_at,
    }));
  }

  removeSilence(id: number): boolean {
    return Number(this.db.prepare('DELETE FROM silences WHERE id = ?').run(id).changes) > 0;
  }

  // ---- Evaluation --------------------------------------------------------

  async evaluate(): Promise<void> {
    const now = Date.now();
    const input = this.getInput();

    if (!this.warmedUp) {
      if (!this.isWarm(input, now)) return;
      this.warmedUp = true;
      log.debug('collectors reported — alert evaluation is live');
    }

    const candidates = new Map<string, Candidate>();

    for (const rule of this.cfg.alerts.rules) {
      if (!rule.enabled) continue;
      for (const candidate of this.evaluateRule(rule, input, now)) {
        candidates.set(candidate.fingerprint, candidate);
      }
    }

    const notifications: Array<{ msg: NotificationMessage; alert: Alert }> = [];

    // Conditions that are true: promote pending -> firing, or refresh values.
    for (const c of candidates.values()) {
      const existing = this.open.get(c.fingerprint);

      if (existing) {
        existing.value = c.value;
        existing.description = c.description;
        if (existing.status === 'firing') {
          const reNotifyMs = this.cfg.notifications.reNotifyMinutes * 60_000;
          const due =
            reNotifyMs > 0 && existing.lastNotifiedAt !== null && now - existing.lastNotifiedAt >= reNotifyMs;
          // Acknowledging an alert stops the reminders.
          if (due && existing.acknowledgedAt === null) {
            notifications.push({ msg: this.buildMessage(existing, 'firing'), alert: existing });
          }
        }
        this.persistAlert(existing);
        continue;
      }

      const since = this.pendingSince.get(c.fingerprint) ?? now;
      this.pendingSince.set(c.fingerprint, since);
      if (now - since < c.rule.forSec * 1000) continue;

      const alert = this.createAlert(c, since, now);
      this.open.set(c.fingerprint, alert);
      this.pendingSince.delete(c.fingerprint);
      log.warn(`FIRING [${alert.severity}] ${alert.title}`);
      bus.publish({ type: 'alert', data: alert });
      this.recordAlertEvent(alert, 'alert_firing');
      if (!this.isSilenced(alert)) notifications.push({ msg: this.buildMessage(alert, 'firing'), alert });
    }

    // Conditions that are no longer true: resolve.
    for (const [fingerprint, alert] of [...this.open]) {
      if (candidates.has(fingerprint)) continue;
      this.resolveAlert(alert, now, true);
      if (this.cfg.notifications.notifyOnResolve && !this.isSilenced(alert)) {
        notifications.push({ msg: this.buildMessage(alert, 'resolved'), alert });
      }
    }
    for (const fingerprint of [...this.pendingSince.keys()]) {
      if (!candidates.has(fingerprint)) this.pendingSince.delete(fingerprint);
    }

    if (notifications.length > 0) {
      await Promise.allSettled(
        notifications.map(async ({ msg, alert }) => {
          const sent = await this.dispatcher.dispatch(msg);
          if (sent > 0 && msg.kind === 'firing') {
            alert.lastNotifiedAt = Date.now();
            alert.notifyCount++;
            this.persistAlert(alert);
          }
        }),
      );
    }

    bus.publish({ type: 'alerts', data: this.getActive() });
  }

  /**
   * True once every host and enabled check has produced at least one reading.
   * A grace period bounds the wait, so one permanently-unknown entity cannot
   * suppress alerting for everything else.
   */
  private isWarm(input: EvaluationInput, now: number): boolean {
    if (now - this.startedAt > WARMUP_GRACE_MS) return true;
    const hostsReady = input.hosts.every((h) => h.status !== 'unknown');
    const checksReady = input.checks.filter((c) => c.enabled).every((c) => c.status !== 'unknown');
    return hostsReady && checksReady;
  }

  private *evaluateRule(rule: RuleConfig, input: EvaluationInput, now: number): Generator<Candidate> {
    switch (rule.type) {
      case 'container_state':
      case 'container_health':
      case 'container_restarts':
      case 'container_cpu':
      case 'container_mem':
        yield* this.evaluateContainerRule(rule, input.containers, now);
        return;
      case 'host_unreachable':
      case 'host_cpu':
      case 'host_mem':
      case 'host_disk':
        yield* this.evaluateHostRule(rule, input.hosts);
        return;
      case 'check_down':
      case 'check_latency':
        yield* this.evaluateCheckRule(rule, input.checks);
        return;
    }
  }

  private *evaluateContainerRule(rule: RuleConfig, containers: ContainerSummary[], now: number): Generator<Candidate> {
    for (const c of containers) {
      if (!globMatch(rule.hosts, c.hostId)) continue;
      if (!globMatch(rule.containers, c.name)) continue;
      if (rule.exclude.length > 0 && globMatch(rule.exclude, c.name)) continue;
      // A host we cannot reach produces its own alert; don't cascade per container.
      if (c.state === 'unknown') continue;

      const key = `${c.hostId}/${c.name}`;
      const base = { rule, entityType: 'container' as const, entityId: key, entityLabel: c.name, hostId: c.hostId };
      const fp = fingerprint(rule.id, 'container', key);

      switch (rule.type) {
        case 'container_state': {
          // Manually stopped containers with restart policy "no" are expected to be down.
          const crashed = c.state === 'dead' || (c.state === 'exited' && c.exitCode !== 0);
          const shouldBeUp = c.restartPolicy === 'always' || c.restartPolicy === 'unless-stopped';
          if (!crashed && !(c.state === 'exited' && shouldBeUp)) break;
          yield {
            ...base,
            fingerprint: fp,
            title: `${c.name} is ${c.state}`,
            description:
              c.exitCode !== null && c.exitCode !== 0
                ? `Container exited with code ${c.exitCode} on ${c.hostName}.`
                : `Container is ${c.state} on ${c.hostName} (restart policy: ${c.restartPolicy}).`,
            value: c.exitCode,
          };
          break;
        }

        case 'container_health': {
          if (c.health !== 'unhealthy') break;
          yield {
            ...base,
            fingerprint: fp,
            title: `${c.name} is unhealthy`,
            description: `Docker healthcheck is failing on ${c.hostName}. Status: ${c.status}`,
            value: null,
          };
          break;
        }

        case 'container_restarts': {
          const count = this.trackRestarts(key, c.restartCount, now);
          if (count < rule.threshold) break;
          yield {
            ...base,
            fingerprint: fp,
            title: `${c.name} is restarting repeatedly`,
            description: `${count} restarts in the last ${formatDuration(RESTART_WINDOW_MS / 1000)} on ${c.hostName}. Total since creation: ${c.restartCount}.`,
            value: count,
          };
          break;
        }

        case 'container_cpu': {
          if (!c.stats || c.state !== 'running') break;
          if (c.stats.cpuPctHost < rule.threshold) break;
          yield {
            ...base,
            fingerprint: fp,
            title: `${c.name} CPU at ${c.stats.cpuPctHost.toFixed(0)}%`,
            description: `Using ${c.stats.cpuPctHost.toFixed(1)}% of ${c.hostName}'s total CPU (${c.stats.cpuPct.toFixed(0)}% of one core).`,
            value: c.stats.cpuPctHost,
          };
          break;
        }

        case 'container_mem': {
          if (!c.stats || c.state !== 'running' || c.stats.memLimitBytes <= 0) break;
          if (c.stats.memPct < rule.threshold) break;
          yield {
            ...base,
            fingerprint: fp,
            title: `${c.name} memory at ${c.stats.memPct.toFixed(0)}%`,
            description: `Using ${formatBytes(c.stats.memUsedBytes)} of ${formatBytes(c.stats.memLimitBytes)} on ${c.hostName}.`,
            value: c.stats.memPct,
          };
          break;
        }
      }
    }
  }

  private *evaluateHostRule(rule: RuleConfig, hosts: DockerHostState[]): Generator<Candidate> {
    for (const h of hosts) {
      if (!globMatch(rule.hosts, h.id)) continue;
      const base = { rule, entityType: 'host' as const, entityId: h.id, entityLabel: h.name, hostId: h.id };

      if (rule.type === 'host_unreachable') {
        if (h.status !== 'offline') continue;
        yield {
          ...base,
          fingerprint: fingerprint(rule.id, 'host', h.id),
          title: `${h.name} is unreachable`,
          description: h.error ?? 'The Docker daemon is not responding.',
          value: null,
        };
        continue;
      }

      // The remaining host rules need metrics, which an offline host won't have.
      if (!h.metrics) continue;

      if (rule.type === 'host_cpu' && h.metrics.cpuPct >= rule.threshold) {
        yield {
          ...base,
          fingerprint: fingerprint(rule.id, 'host', h.id),
          title: `${h.name} CPU at ${h.metrics.cpuPct.toFixed(0)}%`,
          description: `Load average ${h.metrics.load.map((l) => l.toFixed(2)).join(' / ')} across ${h.info?.cpus ?? '?'} cores.`,
          value: h.metrics.cpuPct,
        };
      }

      if (rule.type === 'host_mem' && h.metrics.memPct >= rule.threshold) {
        yield {
          ...base,
          fingerprint: fingerprint(rule.id, 'host', h.id),
          title: `${h.name} memory at ${h.metrics.memPct.toFixed(0)}%`,
          description: `Using ${formatBytes(h.metrics.memUsedBytes)} of ${formatBytes(h.metrics.memTotalBytes)}.`,
          value: h.metrics.memPct,
        };
      }

      if (rule.type === 'host_disk') {
        // One alert per filesystem, so a full /mnt doesn't mask a full /.
        for (const fs of h.metrics.filesystems) {
          if (fs.usedPct < rule.threshold) continue;
          yield {
            ...base,
            entityId: `${h.id}:${fs.mount}`,
            entityLabel: `${h.name} ${fs.mount}`,
            fingerprint: fingerprint(rule.id, 'host', `${h.id}:${fs.mount}`),
            title: `${h.name} ${fs.mount} is ${fs.usedPct.toFixed(0)}% full`,
            description: `${formatBytes(fs.usedBytes)} used of ${formatBytes(fs.totalBytes)} — ${formatBytes(fs.totalBytes - fs.usedBytes)} free.`,
            value: fs.usedPct,
          };
        }
      }
    }
  }

  private *evaluateCheckRule(rule: RuleConfig, checks: CheckState[]): Generator<Candidate> {
    for (const c of checks) {
      if (!c.enabled) continue;
      if (!globMatch(rule.checks, c.id)) continue;
      const base = { rule, entityType: 'check' as const, entityId: c.id, entityLabel: c.name, hostId: null };

      if (rule.type === 'check_down' && c.status === 'down') {
        yield {
          ...base,
          fingerprint: fingerprint(rule.id, 'check', c.id),
          title: `${c.name} is down`,
          description: `${c.target} — ${c.message ?? 'no response'} (${c.consecutiveFailures} consecutive failures).`,
          value: null,
        };
      }

      if (rule.type === 'check_latency' && c.status !== 'down' && c.latencyMs !== null && c.latencyMs >= rule.threshold) {
        yield {
          ...base,
          fingerprint: fingerprint(rule.id, 'check', c.id),
          title: `${c.name} is slow`,
          description: `Responded in ${c.latencyMs.toFixed(0)}ms (threshold ${rule.threshold}ms) — ${c.target}.`,
          value: c.latencyMs,
        };
      }
    }
  }

  /** Records restart-count increases and returns how many happened in the window. */
  private trackRestarts(key: string, restartCount: number, now: number): number {
    const previous = this.lastRestartCount.get(key);
    this.lastRestartCount.set(key, restartCount);

    const history = this.restartHistory.get(key) ?? [];
    // A decrease means the container was recreated; start counting again.
    if (previous !== undefined && restartCount > previous) {
      for (let i = 0; i < restartCount - previous; i++) history.push(now);
    } else if (previous !== undefined && restartCount < previous) {
      history.length = 0;
    }

    const cutoff = now - RESTART_WINDOW_MS;
    const recent = history.filter((t) => t >= cutoff);
    this.restartHistory.set(key, recent);
    return recent.length;
  }

  // ---- Alert lifecycle ---------------------------------------------------

  private createAlert(c: Candidate, startedAt: number, now: number): Alert {
    const alert: Alert = {
      fingerprint: c.fingerprint,
      ruleId: c.rule.id,
      ruleType: c.rule.type,
      severity: c.rule.severity,
      status: 'firing',
      entityType: c.entityType,
      entityId: c.entityId,
      entityLabel: c.entityLabel,
      hostId: c.hostId,
      title: c.title,
      description: c.description,
      value: c.value,
      threshold: c.rule.threshold || null,
      startedAt,
      firedAt: now,
      resolvedAt: null,
      lastNotifiedAt: null,
      notifyCount: 0,
      acknowledgedAt: null,
    };
    this.persistAlert(alert);
    return alert;
  }

  private resolveAlert(alert: Alert, now: number, notifyEvent: boolean): void {
    alert.status = 'resolved';
    alert.resolvedAt = now;
    this.open.delete(alert.fingerprint);
    this.persistAlert(alert);
    log.info(`RESOLVED ${alert.title} (after ${formatDuration((now - alert.startedAt) / 1000)})`);
    if (notifyEvent) this.recordAlertEvent(alert, 'alert_resolved');
    bus.publish({ type: 'alert', data: alert });
  }

  private persistAlert(alert: Alert): void {
    try {
      // The partial unique index keeps one open row per fingerprint; once
      // resolved_at is set the row becomes history and a new one can open.
      this.db
        .prepare(
          `INSERT INTO alerts (fingerprint, rule_id, rule_type, severity, status, entity_type, entity_id,
                               entity_label, host_id, title, description, value, threshold, started_at,
                               fired_at, resolved_at, last_notified_at, notify_count, acknowledged_at)
           VALUES (@fingerprint, @ruleId, @ruleType, @severity, @status, @entityType, @entityId,
                   @entityLabel, @hostId, @title, @description, @value, @threshold, @startedAt,
                   @firedAt, @resolvedAt, @lastNotifiedAt, @notifyCount, @acknowledgedAt)
           ON CONFLICT (fingerprint) WHERE resolved_at IS NULL DO UPDATE SET
             status = excluded.status, description = excluded.description, value = excluded.value,
             severity = excluded.severity, title = excluded.title, resolved_at = excluded.resolved_at,
             last_notified_at = excluded.last_notified_at, notify_count = excluded.notify_count,
             acknowledged_at = excluded.acknowledged_at`,
        )
        .run(alert as unknown as Record<string, SqlParam>);
    } catch (err) {
      log.error(`failed to persist alert ${alert.fingerprint}`, err);
    }
  }

  private restoreOpenAlerts(): void {
    const open = rows<AlertRow>(this.db, 'SELECT * FROM alerts WHERE resolved_at IS NULL');
    for (const r of open) {
      const alert = rowToAlert(r);
      this.open.set(alert.fingerprint, alert);
    }
    if (open.length > 0) log.info(`restored ${open.length} open alert(s) from disk`);
  }

  private recordAlertEvent(alert: Alert, action: string): void {
    const ts = Date.now();
    this.db
      .prepare(
        `INSERT INTO events (ts, host_id, source, entity_type, entity_id, entity_label, action, detail)
         VALUES (?, ?, 'alert', ?, ?, ?, ?, ?)`,
      )
      .run(ts, alert.hostId, alert.entityType, alert.entityId, alert.entityLabel, action, alert.title);
    bus.publishEvent({
      ts,
      hostId: alert.hostId,
      source: 'alert',
      entityType: alert.entityType,
      entityId: alert.entityId,
      entityLabel: alert.entityLabel,
      action,
      detail: alert.title,
    });
  }

  private isSilenced(alert: Alert): boolean {
    const active = rows<{ pattern: string }>(this.db, 'SELECT pattern FROM silences WHERE expires_at > ?', Date.now());
    if (active.length === 0) return false;
    const patterns = active.map((r) => r.pattern);
    return globMatch(patterns, alert.entityLabel) || globMatch(patterns, alert.entityId) || globMatch(patterns, alert.ruleId);
  }

  private buildMessage(alert: Alert, kind: 'firing' | 'resolved'): NotificationMessage {
    const fields: NotificationMessage['fields'] = [];
    if (alert.hostId) fields.push({ name: 'Host', value: alert.hostId });
    fields.push({ name: 'Rule', value: alert.ruleId });
    if (alert.value !== null && alert.threshold !== null) {
      fields.push({ name: 'Value', value: `${round(alert.value)} (threshold ${round(alert.threshold)})` });
    }
    if (kind === 'resolved' && alert.resolvedAt) {
      fields.push({ name: 'Duration', value: formatDuration((alert.resolvedAt - alert.startedAt) / 1000) });
    }

    return {
      kind,
      severity: alert.severity,
      title: kind === 'resolved' ? `Resolved: ${alert.title}` : alert.title,
      // On resolve the stored description is the last *failing* observation,
      // so label it rather than presenting it as the current state.
      description: kind === 'resolved' ? `Back to normal. Last observed: ${alert.description}` : alert.description,
      fields,
      url: this.buildUrl(alert),
      timestamp: Date.now(),
      alert,
    };
  }

  private buildUrl(alert: Alert): string | null {
    const base = this.cfg.server.baseUrl.replace(/\/$/, '');
    if (!base) return null;
    if (alert.entityType === 'container') {
      const [hostId, ...rest] = alert.entityId.split('/');
      return `${base}/containers/${encodeURIComponent(hostId ?? '')}/${encodeURIComponent(rest.join('/'))}`;
    }
    if (alert.entityType === 'check') return `${base}/checks`;
    return `${base}/hosts`;
  }
}

function fingerprint(ruleId: string, entityType: string, entityId: string): string {
  return `${ruleId}|${entityType}|${entityId}`;
}

function round(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

interface AlertRow {
  fingerprint: string;
  rule_id: string;
  rule_type: string;
  severity: string;
  status: string;
  entity_type: string;
  entity_id: string;
  entity_label: string;
  host_id: string | null;
  title: string;
  description: string;
  value: number | null;
  threshold: number | null;
  started_at: number;
  fired_at: number | null;
  resolved_at: number | null;
  last_notified_at: number | null;
  notify_count: number;
  acknowledged_at: number | null;
}

function rowToAlert(row: AlertRow): Alert {
  return {
    fingerprint: row.fingerprint,
    ruleId: row.rule_id,
    ruleType: row.rule_type,
    severity: row.severity as Severity,
    status: row.status as Alert['status'],
    entityType: row.entity_type as Alert['entityType'],
    entityId: row.entity_id,
    entityLabel: row.entity_label,
    hostId: row.host_id,
    title: row.title,
    description: row.description,
    value: row.value,
    threshold: row.threshold,
    startedAt: row.started_at,
    firedAt: row.fired_at,
    resolvedAt: row.resolved_at,
    lastNotifiedAt: row.last_notified_at,
    notifyCount: row.notify_count,
    acknowledgedAt: row.acknowledged_at,
  };
}

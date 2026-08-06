import net from 'node:net';
import { bus } from '../events/bus.ts';
import { every } from '../util/async.ts';
import { createLogger } from '../util/logger.ts';
import { MetricsStore } from '../db/metrics.ts';
import { row } from '../db/index.ts';
import type { CheckConfig, Config } from '../config.ts';
import type { CheckState, CheckStatus } from '../types.ts';
import type { DB } from '../db/index.ts';

const log = createLogger('checks');

interface CheckResult {
  ok: boolean;
  latencyMs: number | null;
  statusCode: number | null;
  message: string;
}

interface CheckRuntime {
  cfg: CheckConfig;
  state: CheckState;
}

export class CheckRunner {
  private checks = new Map<string, CheckRuntime>();
  private abort = new AbortController();

  constructor(
    private readonly cfg: Config,
    private readonly db: DB,
    private readonly metrics: MetricsStore,
  ) {
    for (const c of cfg.checks) {
      this.checks.set(c.id, {
        cfg: c,
        state: {
          id: c.id,
          name: c.name ?? c.id,
          type: c.type,
          group: c.group,
          target: describeTarget(c),
          enabled: c.enabled,
          status: c.enabled ? 'unknown' : 'unknown',
          lastCheckedAt: null,
          latencyMs: null,
          message: null,
          consecutiveFailures: 0,
          uptime24h: null,
          uptime7d: null,
          lastStatusChangeAt: null,
        },
      });
    }
  }

  start(): void {
    for (const rt of this.checks.values()) {
      if (!rt.cfg.enabled) continue;
      every(
        rt.cfg.intervalSec * 1000,
        this.abort.signal,
        () => this.runCheck(rt),
        (e) => log.error(`check "${rt.cfg.id}" threw`, e),
      );
    }
    // Uptime percentages are expensive to recompute per check run.
    every(60_000, this.abort.signal, async () => this.refreshUptime());
    if (this.checks.size > 0) log.info(`running ${this.checks.size} uptime check(s)`);
  }

  stop(): void {
    this.abort.abort();
  }

  getChecks(): CheckState[] {
    return [...this.checks.values()].map((c) => c.state).sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Runs a single check immediately, outside its schedule. */
  async runNow(id: string): Promise<CheckState | null> {
    const rt = this.checks.get(id);
    if (!rt) return null;
    await this.runCheck(rt);
    return rt.state;
  }

  private async runCheck(rt: CheckRuntime): Promise<void> {
    const ts = Date.now();
    const result = rt.cfg.type === 'http' ? await runHttpCheck(rt.cfg) : await runTcpCheck(rt.cfg);

    const prevStatus = rt.state.status;
    if (result.ok) {
      rt.state.consecutiveFailures = 0;
    } else {
      rt.state.consecutiveFailures++;
    }

    // A single blip shouldn't page you; require failureThreshold in a row.
    let status: CheckStatus;
    if (result.ok) {
      const slow = rt.cfg.latencyWarnMs > 0 && (result.latencyMs ?? 0) > rt.cfg.latencyWarnMs;
      status = slow ? 'degraded' : 'up';
    } else {
      status = rt.state.consecutiveFailures >= rt.cfg.failureThreshold ? 'down' : prevStatus === 'unknown' ? 'unknown' : prevStatus;
    }

    rt.state.status = status;
    rt.state.lastCheckedAt = ts;
    rt.state.latencyMs = result.latencyMs;
    rt.state.message = result.message;
    if (status !== prevStatus) rt.state.lastStatusChangeAt = ts;

    try {
      this.db
        .prepare('INSERT INTO check_results (ts, check_id, ok, latency_ms, status_code, message) VALUES (?, ?, ?, ?, ?, ?)')
        .run(ts, rt.cfg.id, result.ok ? 1 : 0, result.latencyMs, result.statusCode, result.message);
    } catch (err) {
      log.error('failed to persist check result', err);
    }

    this.metrics.write(ts, [
      { entityType: 'check', entityId: rt.cfg.id, metric: 'up', value: result.ok ? 1 : 0 },
      ...(result.latencyMs !== null
        ? [{ entityType: 'check' as const, entityId: rt.cfg.id, metric: 'latency_ms', value: result.latencyMs }]
        : []),
    ]);

    if (status !== prevStatus && prevStatus !== 'unknown') {
      log.info(`check "${rt.state.name}" ${prevStatus} -> ${status}: ${result.message}`);
      this.db
        .prepare(
          `INSERT INTO events (ts, host_id, source, entity_type, entity_id, entity_label, action, detail)
           VALUES (?, NULL, 'check', 'check', ?, ?, ?, ?)`,
        )
        .run(ts, rt.cfg.id, rt.state.name, status === 'up' ? 'check_up' : `check_${status}`, result.message);
      bus.publishEvent({
        ts,
        hostId: null,
        source: 'check',
        entityType: 'check',
        entityId: rt.cfg.id,
        entityLabel: rt.state.name,
        action: status === 'up' ? 'check_up' : `check_${status}`,
        detail: result.message,
      });
    }

    bus.publish({ type: 'checks', data: this.getChecks() });
  }

  private refreshUptime(): void {
    const now = Date.now();
    const sql = 'SELECT AVG(ok) * 100.0 AS pct FROM check_results WHERE check_id = ? AND ts >= ?';
    for (const rt of this.checks.values()) {
      rt.state.uptime24h = row<{ pct: number | null }>(this.db, sql, rt.cfg.id, now - 86400_000)?.pct ?? null;
      rt.state.uptime7d = row<{ pct: number | null }>(this.db, sql, rt.cfg.id, now - 7 * 86400_000)?.pct ?? null;
    }
  }
}

async function runHttpCheck(cfg: Extract<CheckConfig, { type: 'http' }>): Promise<CheckResult> {
  const started = performance.now();
  // Node's fetch validates certs globally; per-check opt-out needs an undici
  // dispatcher, so fall back to a raw request when verification is disabled.
  if (!cfg.verifyTls) return runInsecureHttpCheck(cfg, started);

  try {
    const res = await fetch(cfg.url, {
      method: cfg.method,
      headers: { 'User-Agent': 'NOC-Dashboard/1.0', ...cfg.headers },
      redirect: cfg.followRedirects ? 'follow' : 'manual',
      signal: AbortSignal.timeout(cfg.timeoutMs),
    });
    const latencyMs = round(performance.now() - started);

    if (!cfg.expectStatus.includes(res.status)) {
      return { ok: false, latencyMs, statusCode: res.status, message: `Unexpected status ${res.status}` };
    }
    if (cfg.expectBody) {
      const body = await res.text();
      if (!body.includes(cfg.expectBody)) {
        return { ok: false, latencyMs, statusCode: res.status, message: `Body missing "${cfg.expectBody}"` };
      }
    }
    return { ok: true, latencyMs, statusCode: res.status, message: `HTTP ${res.status} in ${latencyMs}ms` };
  } catch (err) {
    return { ok: false, latencyMs: null, statusCode: null, message: describeNetworkError(err) };
  }
}

/** HTTPS request with certificate verification disabled (self-signed home-lab certs). */
function runInsecureHttpCheck(cfg: Extract<CheckConfig, { type: 'http' }>, started: number): Promise<CheckResult> {
  return new Promise((resolve) => {
    void (async () => {
      const { request: httpsRequest } = await import('node:https');
      const { request: httpRequest } = await import('node:http');
      const url = new URL(cfg.url);
      const transport = url.protocol === 'https:' ? httpsRequest : httpRequest;

      const req = transport(
        url,
        {
          method: cfg.method,
          rejectUnauthorized: false,
          headers: { 'User-Agent': 'NOC-Dashboard/1.0', ...cfg.headers },
          timeout: cfg.timeoutMs,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => {
            if (chunks.length < 200) chunks.push(c);
          });
          res.on('end', () => {
            const latencyMs = round(performance.now() - started);
            const status = res.statusCode ?? 0;
            if (!cfg.expectStatus.includes(status)) {
              resolve({ ok: false, latencyMs, statusCode: status, message: `Unexpected status ${status}` });
              return;
            }
            if (cfg.expectBody && !Buffer.concat(chunks).toString('utf8').includes(cfg.expectBody)) {
              resolve({ ok: false, latencyMs, statusCode: status, message: `Body missing "${cfg.expectBody}"` });
              return;
            }
            resolve({ ok: true, latencyMs, statusCode: status, message: `HTTP ${status} in ${latencyMs}ms` });
          });
        },
      );

      req.on('timeout', () => req.destroy(new Error(`Timed out after ${cfg.timeoutMs}ms`)));
      req.on('error', (err) =>
        resolve({ ok: false, latencyMs: null, statusCode: null, message: describeNetworkError(err) }),
      );
      req.end();
    })();
  });
}

function runTcpCheck(cfg: Extract<CheckConfig, { type: 'tcp' }>): Promise<CheckResult> {
  return new Promise((resolve) => {
    const started = performance.now();
    let settled = false;
    const finish = (r: CheckResult) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(r);
    };

    const socket = net.createConnection({ host: cfg.host, port: cfg.port });
    socket.setTimeout(cfg.timeoutMs);

    socket.on('connect', () => {
      const latencyMs = round(performance.now() - started);
      finish({ ok: true, latencyMs, statusCode: null, message: `Connected in ${latencyMs}ms` });
    });
    socket.on('timeout', () =>
      finish({ ok: false, latencyMs: null, statusCode: null, message: `Timed out after ${cfg.timeoutMs}ms` }),
    );
    socket.on('error', (err) => finish({ ok: false, latencyMs: null, statusCode: null, message: describeNetworkError(err) }));
  });
}

function describeTarget(cfg: CheckConfig): string {
  return cfg.type === 'http' ? cfg.url : `${cfg.host}:${cfg.port}`;
}

/** Turns Node's terse error codes into something readable on a dashboard. */
function describeNetworkError(err: unknown): string {
  const e = err as NodeJS.ErrnoException & { name?: string; cause?: NodeJS.ErrnoException };
  const code = e?.code ?? e?.cause?.code;
  switch (code) {
    case 'ECONNREFUSED':
      return 'Connection refused';
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return 'DNS lookup failed';
    case 'EHOSTUNREACH':
      return 'Host unreachable';
    case 'ENETUNREACH':
      return 'Network unreachable';
    case 'ECONNRESET':
      return 'Connection reset';
    case 'ETIMEDOUT':
      return 'Connection timed out';
    case 'CERT_HAS_EXPIRED':
      return 'TLS certificate expired';
    case 'DEPTH_ZERO_SELF_SIGNED_CERT':
    case 'SELF_SIGNED_CERT_IN_CHAIN':
      return 'Self-signed certificate (set verifyTls: false)';
    case 'UNABLE_TO_VERIFY_LEAF_SIGNATURE':
      return 'TLS certificate not trusted';
    default:
      break;
  }
  if (e?.name === 'TimeoutError' || e?.name === 'AbortError') return 'Request timed out';
  return e?.message ?? 'Unknown error';
}

function round(n: number): number {
  return Math.round(n * 10) / 10;
}

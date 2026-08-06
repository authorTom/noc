import http from 'node:http';
import https from 'node:https';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import type { DockerHostConfig } from '../config.ts';

/**
 * Minimal Docker Engine API client.
 *
 * Talks to a unix socket (local daemon or a socket-proxy) or a remote
 * daemon over TCP with optional mutual TLS. Deliberately dependency-free so
 * there is one less native/transitive package in the supply chain.
 */

export interface DockerRequestOptions {
  method?: string;
  path: string;
  body?: unknown;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export class DockerApiError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
    readonly path: string,
  ) {
    super(message);
    this.name = 'DockerApiError';
  }
}

export class DockerClient {
  private readonly agent: http.Agent | https.Agent;
  private readonly useTls: boolean;
  private readonly base: string;

  constructor(private readonly cfg: DockerHostConfig) {
    this.useTls = cfg.type === 'tcp' && !!cfg.tls;
    this.base = cfg.apiVersion ? `/${cfg.apiVersion.replace(/^\/+/, '')}` : '';

    if (this.useTls) {
      const tls = cfg.tls!;
      this.agent = new https.Agent({
        keepAlive: true,
        maxSockets: 12,
        ca: tls.ca ? readFileSync(tls.ca) : undefined,
        cert: tls.cert ? readFileSync(tls.cert) : undefined,
        key: tls.key ? readFileSync(tls.key) : undefined,
        rejectUnauthorized: tls.rejectUnauthorized,
      });
    } else {
      this.agent = new http.Agent({ keepAlive: true, maxSockets: 12 });
    }
  }

  get hostId(): string {
    return this.cfg.id;
  }

  private requestOptions(opts: DockerRequestOptions): http.RequestOptions {
    const common: http.RequestOptions = {
      method: opts.method ?? 'GET',
      path: this.base + opts.path,
      agent: this.agent,
      headers: { Accept: 'application/json' },
    };
    if (this.cfg.type === 'socket') {
      return { ...common, socketPath: this.cfg.socketPath, host: 'localhost' };
    }
    return { ...common, host: this.cfg.host, port: this.cfg.port };
  }

  /** Issues a request and returns the raw response stream plus status. */
  private rawRequest(opts: DockerRequestOptions): Promise<{ res: http.IncomingMessage }> {
    return new Promise((resolve, reject) => {
      const reqOpts = this.requestOptions(opts);
      const payload = opts.body === undefined ? undefined : JSON.stringify(opts.body);
      if (payload !== undefined) {
        reqOpts.headers = {
          ...reqOpts.headers,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        };
      }

      const transport = this.useTls ? https : http;
      const req = transport.request(reqOpts, (res) => resolve({ res }));

      const timeout = opts.timeoutMs ?? 15_000;
      req.setTimeout(timeout, () => req.destroy(new Error(`Docker request timed out after ${timeout}ms`)));
      req.on('error', reject);

      if (opts.signal) {
        if (opts.signal.aborted) req.destroy(new Error('aborted'));
        else opts.signal.addEventListener('abort', () => req.destroy(new Error('aborted')), { once: true });
      }

      if (payload !== undefined) req.write(payload);
      req.end();
    });
  }

  /** Issues a request and parses a JSON response. */
  async request<T>(opts: DockerRequestOptions): Promise<T> {
    const { res } = await this.rawRequest(opts);
    const chunks: Buffer[] = [];
    for await (const chunk of res) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString('utf8');
    const status = res.statusCode ?? 0;

    if (status < 200 || status >= 300) {
      let message = text.slice(0, 500);
      try {
        const parsed = JSON.parse(text) as { message?: string };
        if (parsed.message) message = parsed.message;
      } catch {
        /* keep raw text */
      }
      throw new DockerApiError(message || `HTTP ${status}`, status, opts.path);
    }

    if (!text) return undefined as T;
    return JSON.parse(text) as T;
  }

  /** Issues a request and returns the body stream (logs, events, stats). */
  async stream(opts: DockerRequestOptions): Promise<Readable> {
    const { res } = await this.rawRequest({ ...opts, timeoutMs: opts.timeoutMs ?? 0 });
    const status = res.statusCode ?? 0;
    if (status < 200 || status >= 300) {
      const chunks: Buffer[] = [];
      for await (const chunk of res) chunks.push(chunk as Buffer);
      throw new DockerApiError(Buffer.concat(chunks).toString('utf8').slice(0, 500), status, opts.path);
    }
    return res;
  }

  destroy(): void {
    this.agent.destroy();
  }

  // ---- Endpoint wrappers -------------------------------------------------

  ping(timeoutMs = 5000): Promise<void> {
    return this.request<void>({ path: '/_ping', timeoutMs });
  }

  version(): Promise<DockerVersion> {
    return this.request<DockerVersion>({ path: '/version' });
  }

  info(): Promise<DockerInfo> {
    return this.request<DockerInfo>({ path: '/info' });
  }

  listContainers(all = true): Promise<DockerContainerListItem[]> {
    return this.request<DockerContainerListItem[]>({ path: `/containers/json?all=${all ? 1 : 0}` });
  }

  inspectContainer(id: string): Promise<DockerContainerInspect> {
    return this.request<DockerContainerInspect>({ path: `/containers/${encodeURIComponent(id)}/json` });
  }

  /** One-shot stats. Docker computes the CPU delta internally for stream=false. */
  containerStats(id: string, signal?: AbortSignal): Promise<DockerStats> {
    return this.request<DockerStats>({
      path: `/containers/${encodeURIComponent(id)}/stats?stream=false&one-shot=false`,
      timeoutMs: 20_000,
      signal,
    });
  }

  async startContainer(id: string): Promise<void> {
    await this.request<void>({ method: 'POST', path: `/containers/${encodeURIComponent(id)}/start` });
  }

  async stopContainer(id: string, timeoutSec = 10): Promise<void> {
    await this.request<void>({
      method: 'POST',
      path: `/containers/${encodeURIComponent(id)}/stop?t=${timeoutSec}`,
      timeoutMs: (timeoutSec + 15) * 1000,
    });
  }

  async restartContainer(id: string, timeoutSec = 10): Promise<void> {
    await this.request<void>({
      method: 'POST',
      path: `/containers/${encodeURIComponent(id)}/restart?t=${timeoutSec}`,
      timeoutMs: (timeoutSec + 30) * 1000,
    });
  }

  async pauseContainer(id: string): Promise<void> {
    await this.request<void>({ method: 'POST', path: `/containers/${encodeURIComponent(id)}/pause` });
  }

  async unpauseContainer(id: string): Promise<void> {
    await this.request<void>({ method: 'POST', path: `/containers/${encodeURIComponent(id)}/unpause` });
  }

  /** Returns the last `tail` log lines, de-multiplexed and newline-joined. */
  async containerLogs(id: string, tail = 200, since?: number): Promise<string> {
    const params = new URLSearchParams({
      stdout: '1',
      stderr: '1',
      tail: String(tail),
      timestamps: '1',
    });
    if (since) params.set('since', String(Math.floor(since / 1000)));

    const inspect = await this.inspectContainer(id);
    const stream = await this.stream({
      path: `/containers/${encodeURIComponent(id)}/logs?${params}`,
      timeoutMs: 20_000,
    });
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(chunk as Buffer);
    const buf = Buffer.concat(chunks);
    return inspect.Config?.Tty ? buf.toString('utf8') : demuxDockerStream(buf);
  }

  /** Follows the daemon event stream, invoking `onEvent` per NDJSON line. */
  async followEvents(
    onEvent: (evt: DockerEvent) => void,
    signal: AbortSignal,
    filters?: Record<string, string[]>,
  ): Promise<void> {
    const params = new URLSearchParams();
    if (filters) params.set('filters', JSON.stringify(filters));
    const stream = await this.stream({ path: `/events?${params}`, timeoutMs: 0, signal });

    let buffer = '';
    for await (const chunk of stream) {
      buffer += (chunk as Buffer).toString('utf8');
      let idx: number;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line) continue;
        try {
          onEvent(JSON.parse(line) as DockerEvent);
        } catch {
          /* ignore malformed frames */
        }
      }
    }
  }
}

/**
 * Docker multiplexes stdout/stderr into 8-byte-framed chunks when the
 * container has no TTY: [stream_type, 0,0,0, big-endian uint32 length].
 */
export function demuxDockerStream(buf: Buffer): string {
  const parts: string[] = [];
  let offset = 0;
  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset + 4);
    const start = offset + 8;
    const end = start + length;
    if (end > buf.length) break;
    parts.push(buf.subarray(start, end).toString('utf8'));
    offset = end;
  }
  // Not framed after all (older daemons, TTY containers) — return as-is.
  if (parts.length === 0) return buf.toString('utf8');
  return parts.join('');
}

// ---- Docker API response shapes (only the fields we consume) -------------

export interface DockerVersion {
  Version: string;
  ApiVersion: string;
  Os: string;
  Arch: string;
  KernelVersion: string;
}

export interface DockerInfo {
  Name: string;
  NCPU: number;
  MemTotal: number;
  Containers: number;
  ContainersRunning: number;
  ContainersPaused: number;
  ContainersStopped: number;
  Images: number;
  ServerVersion: string;
  OperatingSystem: string;
  Architecture: string;
  KernelVersion: string;
}

export interface DockerContainerListItem {
  Id: string;
  Names: string[];
  Image: string;
  ImageID: string;
  Command: string;
  Created: number;
  State: string;
  Status: string;
  Ports: Array<{ IP?: string; PrivatePort: number; PublicPort?: number; Type: string }>;
  Labels: Record<string, string>;
  NetworkSettings?: { Networks?: Record<string, unknown> };
}

export interface DockerContainerInspect {
  Id: string;
  Name: string;
  Created: string;
  RestartCount: number;
  Config?: { Tty?: boolean; Image?: string; Labels?: Record<string, string> };
  State: {
    Status: string;
    Running: boolean;
    Paused: boolean;
    Restarting: boolean;
    ExitCode: number;
    StartedAt: string;
    FinishedAt: string;
    Health?: { Status: string; FailingStreak: number };
  };
  HostConfig?: { RestartPolicy?: { Name: string } };
}

export interface DockerStats {
  read: string;
  cpu_stats: CpuStats;
  precpu_stats: CpuStats;
  memory_stats: {
    usage?: number;
    limit?: number;
    stats?: Record<string, number>;
  };
  networks?: Record<string, { rx_bytes: number; tx_bytes: number }>;
  blkio_stats?: { io_service_bytes_recursive?: Array<{ op: string; value: number }> | null };
  pids_stats?: { current?: number };
}

interface CpuStats {
  cpu_usage: { total_usage: number; percpu_usage?: number[] };
  system_cpu_usage?: number;
  online_cpus?: number;
}

export interface DockerEvent {
  Type: string;
  Action: string;
  Actor?: { ID: string; Attributes?: Record<string, string> };
  time: number;
  timeNano?: number;
}

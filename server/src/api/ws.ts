import type { FastifyInstance } from 'fastify';
import type { WebSocket } from 'ws';
import { bus, type ServerMessage } from '../events/bus.ts';
import { SESSION_COOKIE, type AuthService } from '../auth/index.ts';
import { createLogger } from '../util/logger.ts';
import { buildSnapshot, type Services } from './routes.ts';

const log = createLogger('ws');

/** Drop a client that stops answering pings after this long. */
const HEARTBEAT_MS = 30_000;

export function registerWebSocket(app: FastifyInstance, s: Services, auth: AuthService): void {
  const clients = new Set<WebSocket>();

  // One bus subscription fans out to every socket, rather than one per client.
  bus.onMessage((msg: ServerMessage) => {
    if (clients.size === 0) return;
    const payload = JSON.stringify(msg);
    for (const socket of clients) {
      if (socket.readyState === socket.OPEN) {
        socket.send(payload, (err) => {
          if (err) log.debug(`send failed: ${err.message}`);
        });
      }
    }
  });

  app.get('/ws', { websocket: true }, (socket, req) => {
    // The browser sends the session cookie on the upgrade request, so the
    // socket is authenticated exactly like any other endpoint.
    if (!auth.verify(req.cookies[SESSION_COOKIE])) {
      socket.close(4001, 'Unauthorized');
      return;
    }

    clients.add(socket);
    log.debug(`client connected (${clients.size} total)`);

    // Send current state immediately so the UI paints without waiting a tick.
    socket.send(JSON.stringify({ type: 'snapshot', data: buildSnapshot(s) } satisfies ServerMessage));

    let alive = true;
    socket.on('pong', () => {
      alive = true;
    });

    const heartbeat = setInterval(() => {
      if (!alive) {
        log.debug('terminating unresponsive client');
        socket.terminate();
        return;
      }
      alive = false;
      socket.ping();
    }, HEARTBEAT_MS);

    socket.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as { type?: string };
        if (msg.type === 'ping') {
          socket.send(JSON.stringify({ type: 'pong', data: { ts: Date.now() } } satisfies ServerMessage));
        }
      } catch {
        /* ignore malformed client frames */
      }
    });

    socket.on('close', () => {
      clearInterval(heartbeat);
      clients.delete(socket);
      log.debug(`client disconnected (${clients.size} remaining)`);
    });

    socket.on('error', (err) => {
      log.debug(`socket error: ${err.message}`);
      clearInterval(heartbeat);
      clients.delete(socket);
    });
  });
}

import { EventEmitter } from 'node:events';
import type { Alert, ContainerSummary, CheckState, DockerHostState, Snapshot } from '../types.ts';

/** Messages pushed to connected browsers over the WebSocket. */
export type ServerMessage =
  | { type: 'snapshot'; data: Snapshot }
  | { type: 'hosts'; data: DockerHostState[] }
  | { type: 'containers'; data: ContainerSummary[] }
  | { type: 'checks'; data: CheckState[] }
  | { type: 'alert'; data: Alert }
  | { type: 'alerts'; data: Alert[] }
  | { type: 'event'; data: SystemEvent }
  | { type: 'pong'; data: { ts: number } };

export interface SystemEvent {
  ts: number;
  hostId: string | null;
  source: 'docker' | 'noc' | 'check' | 'alert';
  entityType: string | null;
  entityId: string | null;
  entityLabel: string | null;
  action: string;
  detail: string | null;
}

/**
 * Single in-process fan-out point. Collectors publish, the WebSocket layer
 * and the alert engine subscribe.
 */
class Bus extends EventEmitter {
  publish(msg: ServerMessage): void {
    this.emit('message', msg);
  }

  onMessage(fn: (msg: ServerMessage) => void): () => void {
    this.on('message', fn);
    return () => this.off('message', fn);
  }

  publishEvent(evt: SystemEvent): void {
    this.emit('system-event', evt);
    this.publish({ type: 'event', data: evt });
  }

  onEvent(fn: (evt: SystemEvent) => void): () => void {
    this.on('system-event', fn);
    return () => this.off('system-event', fn);
  }
}

export const bus = new Bus();
bus.setMaxListeners(100);

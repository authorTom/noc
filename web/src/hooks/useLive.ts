import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api/client';
import type { Alert, CheckState, ContainerSummary, DockerHostState, ServerMessage, SystemEvent } from '../api/types';

export type ConnectionState = 'connecting' | 'live' | 'reconnecting' | 'offline';

export interface LiveData {
  hosts: DockerHostState[];
  containers: ContainerSummary[];
  checks: CheckState[];
  alerts: Alert[];
  events: SystemEvent[];
  connection: ConnectionState;
  lastUpdate: number | null;
  refresh: () => Promise<void>;
}

const MAX_EVENTS = 200;
const MAX_BACKOFF_MS = 15_000;

/**
 * Holds the whole live view. One WebSocket feeds every page, with a REST
 * snapshot as the initial paint and as the fallback when the socket is down.
 */
export function useLive(enabled: boolean): LiveData {
  const [hosts, setHosts] = useState<DockerHostState[]>([]);
  const [containers, setContainers] = useState<ContainerSummary[]>([]);
  const [checks, setChecks] = useState<CheckState[]>([]);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [events, setEvents] = useState<SystemEvent[]>([]);
  const [connection, setConnection] = useState<ConnectionState>('connecting');
  const [lastUpdate, setLastUpdate] = useState<number | null>(null);

  const socketRef = useRef<WebSocket | null>(null);
  const retryRef = useRef(0);
  const timerRef = useRef<number | null>(null);
  const closedRef = useRef(false);

  const refresh = useCallback(async () => {
    const snapshot = await api.overview();
    setHosts(snapshot.hosts);
    setContainers(snapshot.containers);
    setChecks(snapshot.checks);
    setAlerts(snapshot.alerts);
    setLastUpdate(Date.now());
  }, []);

  const applyMessage = useCallback((msg: ServerMessage) => {
    switch (msg.type) {
      case 'snapshot':
        setHosts(msg.data.hosts);
        setContainers(msg.data.containers);
        setChecks(msg.data.checks);
        setAlerts(msg.data.alerts);
        break;
      case 'hosts':
        setHosts(msg.data);
        break;
      case 'containers':
        setContainers(msg.data);
        break;
      case 'checks':
        setChecks(msg.data);
        break;
      case 'alerts':
        setAlerts(msg.data);
        break;
      case 'alert':
        // A single alert update: replace it, or drop it once resolved.
        setAlerts((prev) => {
          const without = prev.filter((a) => a.fingerprint !== msg.data.fingerprint);
          return msg.data.status === 'resolved' ? without : [msg.data, ...without];
        });
        break;
      case 'event':
        setEvents((prev) => [msg.data, ...prev].slice(0, MAX_EVENTS));
        return; // events don't count as a state refresh
      case 'pong':
        return;
    }
    setLastUpdate(Date.now());
  }, []);

  useEffect(() => {
    if (!enabled) return;
    closedRef.current = false;

    // Seed from REST so the first paint doesn't wait on the socket handshake.
    void refresh().catch(() => {});
    void api
      .events(50)
      .then(setEvents)
      .catch(() => {});

    const connect = (): void => {
      if (closedRef.current) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const socket = new WebSocket(`${proto}//${window.location.host}/ws`);
      socketRef.current = socket;

      socket.onopen = () => {
        retryRef.current = 0;
        setConnection('live');
      };

      socket.onmessage = (evt) => {
        try {
          applyMessage(JSON.parse(evt.data as string) as ServerMessage);
        } catch {
          /* ignore malformed frame */
        }
      };

      socket.onclose = (evt) => {
        socketRef.current = null;
        if (closedRef.current) return;
        // 4001 means the session expired — a reload sends us to the login screen.
        if (evt.code === 4001) {
          setConnection('offline');
          window.location.reload();
          return;
        }
        setConnection('reconnecting');
        const delay = Math.min(500 * 2 ** retryRef.current, MAX_BACKOFF_MS);
        retryRef.current++;
        timerRef.current = window.setTimeout(connect, delay);
      };

      socket.onerror = () => socket.close();
    };

    connect();

    // While the socket is down, fall back to polling so the UI still updates.
    const poll = window.setInterval(() => {
      if (socketRef.current?.readyState !== WebSocket.OPEN) void refresh().catch(() => {});
    }, 10_000);

    return () => {
      closedRef.current = true;
      if (timerRef.current) window.clearTimeout(timerRef.current);
      window.clearInterval(poll);
      socketRef.current?.close();
      socketRef.current = null;
    };
  }, [enabled, applyMessage, refresh]);

  // Reconnect immediately when the tab is focused after being backgrounded.
  useEffect(() => {
    if (!enabled) return;
    const onVisible = (): void => {
      if (document.visibilityState === 'visible' && socketRef.current?.readyState !== WebSocket.OPEN) {
        void refresh().catch(() => {});
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [enabled, refresh]);

  return useMemo(
    () => ({ hosts, containers, checks, alerts, events, connection, lastUpdate, refresh }),
    [hosts, containers, checks, alerts, events, connection, lastUpdate, refresh],
  );
}

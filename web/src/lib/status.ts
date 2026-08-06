import type { StatusTone } from '../components/ui';
import type { Alert, CheckStatus, ContainerSummary, DockerHostState, HostStatus, Severity } from '../api/types';

/** Every mapper returns a tone *and* a label — colour never travels alone. */
export interface StatusView {
  tone: StatusTone;
  label: string;
}

export function containerStatus(c: ContainerSummary): StatusView {
  if (c.state === 'running') {
    if (c.health === 'unhealthy') return { tone: 'crit', label: 'Unhealthy' };
    if (c.health === 'starting') return { tone: 'warn', label: 'Starting' };
    return { tone: 'ok', label: c.health === 'healthy' ? 'Healthy' : 'Running' };
  }
  switch (c.state) {
    case 'restarting':
      return { tone: 'warn', label: 'Restarting' };
    case 'paused':
      return { tone: 'warn', label: 'Paused' };
    case 'created':
      return { tone: 'idle', label: 'Created' };
    case 'exited':
      // A clean exit is normal for one-shot jobs; a non-zero code is not.
      return c.exitCode && c.exitCode !== 0
        ? { tone: 'crit', label: `Exited (${c.exitCode})` }
        : { tone: 'idle', label: 'Stopped' };
    case 'dead':
      return { tone: 'crit', label: 'Dead' };
    case 'removing':
      return { tone: 'idle', label: 'Removing' };
    default:
      return { tone: 'idle', label: 'Unknown' };
  }
}

export function hostStatus(status: HostStatus): StatusView {
  switch (status) {
    case 'online':
      return { tone: 'ok', label: 'Online' };
    case 'degraded':
      return { tone: 'warn', label: 'Degraded' };
    case 'offline':
      return { tone: 'crit', label: 'Offline' };
    default:
      return { tone: 'idle', label: 'Unknown' };
  }
}

export function checkStatus(status: CheckStatus): StatusView {
  switch (status) {
    case 'up':
      return { tone: 'ok', label: 'Up' };
    case 'degraded':
      return { tone: 'warn', label: 'Slow' };
    case 'down':
      return { tone: 'crit', label: 'Down' };
    default:
      return { tone: 'idle', label: 'Pending' };
  }
}

export function severityTone(severity: Severity): StatusTone {
  if (severity === 'critical') return 'crit';
  if (severity === 'warning') return 'warn';
  return 'idle';
}

/** Colour for a utilisation percentage, using the reserved status thresholds. */
export function usageTone(pct: number | null | undefined, warnAt = 75, critAt = 90): StatusTone {
  if (pct == null || !Number.isFinite(pct)) return 'idle';
  if (pct >= critAt) return 'crit';
  if (pct >= warnAt) return 'warn';
  return 'ok';
}

/** Worst single state across the fleet, for the headline tile. */
export function fleetStatus(hosts: DockerHostState[], alerts: Alert[]): StatusView {
  if (alerts.some((a) => a.severity === 'critical')) return { tone: 'crit', label: 'Critical' };
  if (hosts.some((h) => h.status === 'offline')) return { tone: 'crit', label: 'Host down' };
  if (alerts.some((a) => a.severity === 'warning')) return { tone: 'warn', label: 'Degraded' };
  if (hosts.length === 0 || hosts.every((h) => h.status === 'unknown')) return { tone: 'idle', label: 'Starting up' };
  return { tone: 'ok', label: 'All systems normal' };
}

/** Human label for a Docker event action. */
export function eventLabel(action: string): string {
  const map: Record<string, string> = {
    start: 'Started',
    stop: 'Stopped',
    die: 'Exited',
    kill: 'Killed',
    restart: 'Restarted',
    oom: 'Out of memory',
    create: 'Created',
    destroy: 'Removed',
    pause: 'Paused',
    unpause: 'Resumed',
    health_status: 'Health changed',
    host_unreachable: 'Host unreachable',
    host_reconnected: 'Host reconnected',
    check_up: 'Check recovered',
    check_down: 'Check failed',
    check_degraded: 'Check slow',
    alert_firing: 'Alert fired',
    alert_resolved: 'Alert resolved',
    manual_start: 'Started manually',
    manual_stop: 'Stopped manually',
    manual_restart: 'Restarted manually',
    manual_pause: 'Paused manually',
    manual_unpause: 'Resumed manually',
  };
  return map[action] ?? action.replace(/_/g, ' ');
}

export function eventTone(action: string): StatusTone {
  if (['die', 'kill', 'oom', 'host_unreachable', 'check_down', 'alert_firing', 'destroy'].includes(action)) {
    return 'crit';
  }
  if (['restart', 'pause', 'stop', 'check_degraded', 'health_status', 'manual_stop'].includes(action)) return 'warn';
  if (['start', 'host_reconnected', 'check_up', 'alert_resolved', 'unpause'].includes(action)) return 'ok';
  return 'idle';
}

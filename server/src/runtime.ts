import { AlertEngine } from './alerts/engine.ts';
import { NotificationDispatcher } from './alerts/notifiers/index.ts';
import { CheckRunner } from './checks/runner.ts';
import { DockerMonitor } from './docker/monitor.ts';
import { MetricsStore } from './db/metrics.ts';
import { setLogLevel } from './util/logger.ts';
import { createLogger } from './util/logger.ts';
import type { ConfigStore, Section } from './settings/store.ts';
import type { Config } from './config.ts';
import type { DB } from './db/index.ts';

const log = createLogger('runtime');

/**
 * Owns the mutable half of the process — collectors, checks, notifiers and the
 * alert engine — so a settings change can rebuild exactly the parts it affects
 * while the HTTP server, database and open sessions stay up.
 *
 * Rebuilding is preferred over mutating a running collector: the subsystems
 * hold interval loops, event streams and keep-alive sockets whose lifetimes are
 * tied to a config snapshot, and tearing those down is the only way to be sure
 * a removed host stops being polled.
 */
export class Runtime {
  monitor!: DockerMonitor;
  checks!: CheckRunner;
  alerts!: AlertEngine;
  dispatcher!: NotificationDispatcher;

  constructor(
    private readonly store: ConfigStore,
    private readonly db: DB,
    private readonly metrics: MetricsStore,
  ) {}

  start(): void {
    const cfg = this.store.get();
    this.dispatcher = new NotificationDispatcher(cfg, this.db);
    this.monitor = new DockerMonitor(cfg, this.db, this.metrics);
    this.checks = new CheckRunner(cfg, this.db, this.metrics);
    this.alerts = new AlertEngine(cfg, this.db, this.dispatcher);

    this.monitor.start();
    this.checks.start();
    this.alerts.start(() => this.snapshotSources());

    this.store.onChange((section, next) => this.apply(section, next));
  }

  stop(): void {
    this.monitor.stop();
    this.checks.stop();
    this.alerts.stop();
  }

  private snapshotSources(): {
    hosts: ReturnType<DockerMonitor['getHosts']>;
    containers: ReturnType<DockerMonitor['getContainers']>;
    checks: ReturnType<CheckRunner['getChecks']>;
  } {
    return {
      hosts: this.monitor.getHosts(),
      containers: this.monitor.getContainers(),
      checks: this.checks.getChecks(),
    };
  }

  /** Restarts only the subsystems a section actually feeds. */
  private apply(section: Section, cfg: Config): void {
    switch (section) {
      case 'server':
        // port/host are env-owned and cannot change here; log level can.
        setLogLevel(cfg.server.logLevel);
        log.info(`log level set to ${cfg.server.logLevel}`);
        break;

      case 'collection':
      case 'dockerHosts':
        this.restartMonitor(cfg);
        break;

      case 'checks':
        this.restartChecks(cfg);
        break;

      case 'notifications':
        this.restartNotifications(cfg);
        break;

      case 'alerts':
        this.restartAlerts(cfg);
        break;
    }
  }

  private restartMonitor(cfg: Config): void {
    log.info('restarting Docker monitor');
    this.monitor.stop();
    this.monitor = new DockerMonitor(cfg, this.db, this.metrics);
    this.monitor.start();
  }

  private restartChecks(cfg: Config): void {
    log.info('restarting check runner');
    this.checks.stop();
    this.checks = new CheckRunner(cfg, this.db, this.metrics);
    this.checks.start();
  }

  private restartNotifications(cfg: Config): void {
    log.info('rebuilding notification channels');
    this.dispatcher = new NotificationDispatcher(cfg, this.db);
    // The engine holds the dispatcher, so it has to be rebuilt alongside it.
    // Open alerts are reloaded from the database, so none are lost.
    this.restartAlerts(cfg);
  }

  private restartAlerts(cfg: Config): void {
    this.alerts.stop();
    this.alerts = new AlertEngine(cfg, this.db, this.dispatcher);
    this.alerts.start(() => this.snapshotSources());
  }
}

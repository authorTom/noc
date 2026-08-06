import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * Storage is Node's built-in SQLite. Using it instead of better-sqlite3 keeps
 * the image free of native compilation, so amd64 and arm64 builds are
 * identical and there is no prebuild-gap risk on new Node releases.
 */
export type DB = DatabaseSync;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Full-resolution samples. Pruned by collection.retentionRawHours.
CREATE TABLE IF NOT EXISTS metrics_raw (
  ts          INTEGER NOT NULL,
  entity_type TEXT    NOT NULL,
  entity_id   TEXT    NOT NULL,
  metric      TEXT    NOT NULL,
  value       REAL    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_metrics_raw_lookup
  ON metrics_raw (entity_type, entity_id, metric, ts);
CREATE INDEX IF NOT EXISTS idx_metrics_raw_ts ON metrics_raw (ts);

-- 5-minute rollups. Pruned by collection.retentionRollupDays.
CREATE TABLE IF NOT EXISTS metrics_5m (
  ts          INTEGER NOT NULL,
  entity_type TEXT    NOT NULL,
  entity_id   TEXT    NOT NULL,
  metric      TEXT    NOT NULL,
  avg_value   REAL    NOT NULL,
  min_value   REAL    NOT NULL,
  max_value   REAL    NOT NULL,
  samples     INTEGER NOT NULL,
  PRIMARY KEY (entity_type, entity_id, metric, ts)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_metrics_5m_ts ON metrics_5m (ts);

CREATE TABLE IF NOT EXISTS alerts (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  fingerprint      TEXT    NOT NULL,
  rule_id          TEXT    NOT NULL,
  rule_type        TEXT    NOT NULL,
  severity         TEXT    NOT NULL,
  status           TEXT    NOT NULL,
  entity_type      TEXT    NOT NULL,
  entity_id        TEXT    NOT NULL,
  entity_label     TEXT    NOT NULL,
  host_id          TEXT,
  title            TEXT    NOT NULL,
  description      TEXT    NOT NULL,
  value            REAL,
  threshold        REAL,
  started_at       INTEGER NOT NULL,
  fired_at         INTEGER,
  resolved_at      INTEGER,
  last_notified_at INTEGER,
  notify_count     INTEGER NOT NULL DEFAULT 0,
  acknowledged_at  INTEGER
);
-- At most one open alert per fingerprint; history rows are all resolved.
CREATE UNIQUE INDEX IF NOT EXISTS idx_alerts_open
  ON alerts (fingerprint) WHERE resolved_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_alerts_started ON alerts (started_at DESC);
CREATE INDEX IF NOT EXISTS idx_alerts_entity ON alerts (entity_type, entity_id);

CREATE TABLE IF NOT EXISTS check_results (
  ts          INTEGER NOT NULL,
  check_id    TEXT    NOT NULL,
  ok          INTEGER NOT NULL,
  latency_ms  REAL,
  status_code INTEGER,
  message     TEXT
);
CREATE INDEX IF NOT EXISTS idx_check_results ON check_results (check_id, ts DESC);
CREATE INDEX IF NOT EXISTS idx_check_results_ts ON check_results (ts);

-- Docker daemon events plus NOC's own lifecycle events.
CREATE TABLE IF NOT EXISTS events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  ts           INTEGER NOT NULL,
  host_id      TEXT,
  source       TEXT    NOT NULL,
  entity_type  TEXT,
  entity_id    TEXT,
  entity_label TEXT,
  action       TEXT    NOT NULL,
  detail       TEXT
);
CREATE INDEX IF NOT EXISTS idx_events_ts ON events (ts DESC);

CREATE TABLE IF NOT EXISTS notification_log (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  ts           INTEGER NOT NULL,
  channel_id   TEXT    NOT NULL,
  channel_type TEXT    NOT NULL,
  fingerprint  TEXT,
  kind         TEXT    NOT NULL,
  ok           INTEGER NOT NULL,
  error        TEXT
);
CREATE INDEX IF NOT EXISTS idx_notification_log_ts ON notification_log (ts DESC);

-- UI-editable configuration. One JSON document per section; the database is
-- authoritative once seeded from noc.yml on first run.
CREATE TABLE IF NOT EXISTS settings (
  section    TEXT PRIMARY KEY,
  value      TEXT    NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Silences suppress notifications without deleting the underlying alert.
CREATE TABLE IF NOT EXISTS silences (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  pattern    TEXT    NOT NULL,
  reason     TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
`;

export function openDatabase(path: string): DB {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  // WAL keeps the collectors writing while the API reads.
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec(SCHEMA);
  return db;
}

/**
 * node:sqlite types every column as `SQLOutputValue`, so callers would have to
 * double-cast at each site. These helpers do it once, in one place.
 */
export type SqlParam = string | number | bigint | null | Uint8Array;

export function rows<T>(db: DB, sql: string, ...params: SqlParam[]): T[] {
  return db.prepare(sql).all(...params) as unknown as T[];
}

export function row<T>(db: DB, sql: string, ...params: SqlParam[]): T | undefined {
  return db.prepare(sql).get(...params) as unknown as T | undefined;
}

/** Runs `fn` inside a transaction, rolling back if it throws. */
export function transaction<T>(db: DB, fn: () => T): T {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* the transaction was already aborted by SQLite */
    }
    throw err;
  }
}

export function getMeta(db: DB, key: string): string | null {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

export function setMeta(db: DB, key: string, value: string): void {
  db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
    key,
    value,
  );
}

import { row, rows, transaction, type DB } from './index.ts';

export type EntityType = 'container' | 'host' | 'check';

export interface Sample {
  entityType: EntityType;
  entityId: string;
  metric: string;
  value: number;
}

export interface SeriesPoint {
  ts: number;
  value: number;
  min?: number;
  max?: number;
}

const FIVE_MIN = 5 * 60_000;

export class MetricsStore {
  private insertRaw;
  private lastRollupTs = 0;

  constructor(
    private db: DB,
    /** Must match collection.retentionRawHours — it decides raw vs rollup reads. */
    private retentionRawHours: number,
  ) {
    this.insertRaw = db.prepare(
      'INSERT INTO metrics_raw (ts, entity_type, entity_id, metric, value) VALUES (?, ?, ?, ?, ?)',
    );
  }

  /** Writes a batch of samples sharing one timestamp inside a single transaction. */
  write(ts: number, samples: Sample[]): void {
    if (samples.length === 0) return;
    transaction(this.db, () => {
      for (const s of samples) {
        if (!Number.isFinite(s.value)) continue;
        this.insertRaw.run(ts, s.entityType, s.entityId, s.metric, s.value);
      }
    });
  }

  /**
   * Reads a series, choosing raw samples or 5-minute rollups by whether the
   * window reaches past the raw retention boundary.
   *
   * The boundary must come from retention, not from the oldest stored sample:
   * on a young install MIN(ts) is recent, so every window longer than the
   * database's own age would fall through to rollups that have not been
   * computed yet, and the chart would render empty.
   */
  series(
    entityType: EntityType,
    entityId: string,
    metric: string,
    fromTs: number,
    toTs: number,
    maxPoints = 500,
  ): SeriesPoint[] {
    const rawBoundary = Date.now() - this.retentionRawHours * 3600_000;

    if (fromTs < rawBoundary) {
      const rolled = rows<SeriesPoint>(
        this.db,
        `SELECT ts, avg_value AS value, min_value AS min, max_value AS max
           FROM metrics_5m
          WHERE entity_type = ? AND entity_id = ? AND metric = ? AND ts >= ? AND ts <= ?
          ORDER BY ts`,
        entityType,
        entityId,
        metric,
        fromTs,
        toTs,
      );
      // Rollups lag by up to one bucket, and a fresh install has none at all.
      // Raw data still covers the recent end of the window, so prefer it
      // rather than returning nothing.
      if (rolled.length > 0) return downsample(rolled, maxPoints);
    }

    const raw = rows<SeriesPoint>(
      this.db,
      `SELECT ts, value FROM metrics_raw
        WHERE entity_type = ? AND entity_id = ? AND metric = ? AND ts >= ? AND ts <= ?
        ORDER BY ts`,
      entityType,
      entityId,
      metric,
      fromTs,
      toTs,
    );
    return downsample(raw, maxPoints);
  }

  /** Latest value for a metric, or null if never recorded. */
  latest(entityType: EntityType, entityId: string, metric: string): number | null {
    const found = row<{ value: number }>(
      this.db,
      `SELECT value FROM metrics_raw
        WHERE entity_type = ? AND entity_id = ? AND metric = ?
        ORDER BY ts DESC LIMIT 1`,
      entityType,
      entityId,
      metric,
    );
    return found?.value ?? null;
  }

  /**
   * Folds completed 5-minute buckets from raw into `metrics_5m`.
   * Idempotent — re-running over the same window just overwrites.
   */
  rollup(now = Date.now()): number {
    const boundary = Math.floor(now / FIVE_MIN) * FIVE_MIN;
    const from = this.lastRollupTs || boundary - 24 * 60 * 60_000;
    if (boundary <= from) return 0;

    const result = this.db
      .prepare(
        `INSERT INTO metrics_5m (ts, entity_type, entity_id, metric, avg_value, min_value, max_value, samples)
         SELECT (ts / ${FIVE_MIN}) * ${FIVE_MIN} AS bucket, entity_type, entity_id, metric,
                AVG(value), MIN(value), MAX(value), COUNT(*)
           FROM metrics_raw
          WHERE ts >= ? AND ts < ?
          GROUP BY bucket, entity_type, entity_id, metric
         ON CONFLICT (entity_type, entity_id, metric, ts) DO UPDATE SET
              avg_value = excluded.avg_value,
              min_value = excluded.min_value,
              max_value = excluded.max_value,
              samples   = excluded.samples`,
      )
      .run(from, boundary);

    this.lastRollupTs = boundary;
    return Number(result.changes);
  }

  /** Deletes data past its retention window. Returns rows removed per table. */
  prune(retentionRawHours: number, retentionRollupDays: number, retentionEventDays: number): Record<string, number> {
    const now = Date.now();
    const rawCut = now - retentionRawHours * 3600_000;
    const rollCut = now - retentionRollupDays * 86400_000;
    const evtCut = now - retentionEventDays * 86400_000;

    const del = (sql: string, cutoff: number): number => Number(this.db.prepare(sql).run(cutoff).changes);

    const raw = del('DELETE FROM metrics_raw WHERE ts < ?', rawCut);
    const roll = del('DELETE FROM metrics_5m WHERE ts < ?', rollCut);
    const checks = del('DELETE FROM check_results WHERE ts < ?', rollCut);
    const events = del('DELETE FROM events WHERE ts < ?', evtCut);
    const alerts = del('DELETE FROM alerts WHERE resolved_at IS NOT NULL AND resolved_at < ?', evtCut);
    const notifs = del('DELETE FROM notification_log WHERE ts < ?', evtCut);
    this.db.prepare('DELETE FROM silences WHERE expires_at < ?').run(now);

    return { metrics_raw: raw, metrics_5m: roll, check_results: checks, events, alerts, notification_log: notifs };
  }
}

/** Reduces a series to at most `maxPoints` by averaging adjacent buckets. */
function downsample(points: SeriesPoint[], maxPoints: number): SeriesPoint[] {
  if (points.length <= maxPoints) return points;
  const factor = Math.ceil(points.length / maxPoints);
  const out: SeriesPoint[] = [];
  for (let i = 0; i < points.length; i += factor) {
    const slice = points.slice(i, i + factor);
    let sum = 0;
    let min = Infinity;
    let max = -Infinity;
    for (const p of slice) {
      sum += p.value;
      min = Math.min(min, p.min ?? p.value);
      max = Math.max(max, p.max ?? p.value);
    }
    out.push({ ts: slice[0]!.ts, value: sum / slice.length, min, max });
  }
  return out;
}

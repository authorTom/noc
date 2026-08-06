import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { z } from 'zod';
import {
  alertsSchema,
  checkSchema,
  collectionSchema,
  dockerHostSchema,
  loadConfig,
  notificationsSchema,
  serverSchema,
  type Config,
} from '../config.ts';
import { getMeta, row, setMeta, transaction, type DB } from '../db/index.ts';
import { decryptSecret, encryptSecret } from '../util/crypto.ts';
import { createLogger } from '../util/logger.ts';

const log = createLogger('settings');

/** Sections the UI can edit. `auth` is deliberately absent — see below. */
export const EDITABLE_SECTIONS = [
  'server',
  'collection',
  'dockerHosts',
  'checks',
  'notifications',
  'alerts',
] as const;
export type Section = (typeof EDITABLE_SECTIONS)[number];

/**
 * Fields that must keep coming from the environment. The container binds the
 * port at startup and the login credentials gate access to this very UI, so
 * neither can be safely owned by a form inside it.
 */
export const ENV_OWNED_FIELDS = ['server.port', 'server.host', 'auth.*'] as const;

/**
 * The database is the source of truth for editable settings.
 *
 * `noc.yml` seeds it on first run and is then ignored, which is the only model
 * that avoids "I edited the file and nothing happened" *and* "I edited the UI
 * and my file overwrote it" at the same time. Settings → Export regenerates a
 * YAML file from the live config so it can still live in git.
 */
export class ConfigStore extends EventEmitter {
  private current!: Config;

  constructor(
    private readonly db: DB,
    private readonly configPath: string,
  ) {
    super();
    this.load();
  }

  /** The effective configuration. Secrets are decrypted lazily by consumers. */
  get(): Config {
    return this.current;
  }

  /** True the first time NOC runs against an empty database. */
  get wasSeeded(): boolean {
    return getMeta(this.db, 'settings_seeded_at') !== null;
  }

  get seededFrom(): string | null {
    return getMeta(this.db, 'settings_seeded_from');
  }

  private load(): void {
    // Environment and file are always parsed: they own port/host/auth, and
    // they are the seed source on first run.
    const fileConfig = loadConfig(this.configPath);

    if (!this.wasSeeded) {
      const fromFile = existsSync(this.configPath);
      this.seed(fileConfig);
      setMeta(this.db, 'settings_seeded_at', String(Date.now()));
      setMeta(this.db, 'settings_seeded_from', fromFile ? this.configPath : 'built-in defaults');
      log.info(
        fromFile
          ? `seeded settings from ${this.configPath} — the database is authoritative from now on`
          : 'seeded settings from built-in defaults — configure NOC from the Settings page',
      );
    }

    this.current = this.compose(fileConfig);
  }

  /** Writes each editable section into the database for the first time. */
  private seed(fileConfig: Config): void {
    transaction(this.db, () => {
      for (const section of EDITABLE_SECTIONS) {
        // Secrets arriving from YAML/env are encrypted as they land.
        this.writeSection(section, encryptSectionSecrets(section, fileConfig[section]));
      }
    });
  }

  /** Merges stored sections over the env/file config. */
  private compose(fileConfig: Config): Config {
    const merged: Config = { ...fileConfig };

    for (const section of EDITABLE_SECTIONS) {
      const stored = this.readSection(section);
      if (stored === null) continue;
      const parsed = sectionSchema(section).safeParse(stored);
      if (!parsed.success) {
        log.error(`stored "${section}" settings are invalid, falling back to the file: ${parsed.error.issues[0]?.message}`);
        continue;
      }
      // Consumers (notifiers, collectors) want usable values, so decrypt here.
      // The settings API masks them again before anything reaches the browser.
      (merged as Record<string, unknown>)[section] = decryptSectionSecrets(section, parsed.data);
    }

    // Infrastructure stays with the environment regardless of what is stored.
    merged.server.port = fileConfig.server.port;
    merged.server.host = fileConfig.server.host;
    merged.auth = fileConfig.auth;

    return merged;
  }

  private readSection(section: Section): unknown | null {
    const found = row<{ value: string }>(this.db, 'SELECT value FROM settings WHERE section = ?', section);
    if (!found) return null;
    try {
      return JSON.parse(found.value);
    } catch {
      log.error(`stored "${section}" settings are not valid JSON`);
      return null;
    }
  }

  private writeSection(section: Section, value: unknown): void {
    this.db
      .prepare(
        `INSERT INTO settings (section, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(section) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(section, JSON.stringify(value), Date.now());
  }

  /**
   * Validates and persists one section, then publishes the change so the
   * runtime can restart whatever it affects.
   */
  update(section: Section, value: unknown): Config {
    const parsed = sectionSchema(section).safeParse(value);
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((i) => `${i.path.join('.') || section}: ${i.message}`)
        .join('; ');
      throw new ValidationError(detail);
    }

    assertUniqueIds(section, parsed.data);

    // encryptSecret is a no-op on values that are already ciphertext, so
    // unchanged secrets round-trip untouched.
    this.writeSection(section, encryptSectionSecrets(section, parsed.data));
    const fileConfig = loadConfig(this.configPath);
    this.current = this.compose(fileConfig);

    log.info(`settings section "${section}" updated`);
    this.emit('change', section, this.current);
    return this.current;
  }

  /** Discards stored settings and re-seeds from the YAML file. */
  reloadFromFile(): Config {
    const fileConfig = loadConfig(this.configPath);
    transaction(this.db, () => {
      this.db.prepare('DELETE FROM settings').run();
      for (const section of EDITABLE_SECTIONS) {
        this.writeSection(section, encryptSectionSecrets(section, fileConfig[section]));
      }
    });
    this.current = this.compose(fileConfig);
    log.warn(`settings re-seeded from ${this.configPath}, discarding UI changes`);
    for (const section of EDITABLE_SECTIONS) this.emit('change', section, this.current);
    return this.current;
  }

  onChange(fn: (section: Section, cfg: Config) => void): () => void {
    this.on('change', fn);
    return () => this.off('change', fn);
  }
}

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

function sectionSchema(section: Section): z.ZodTypeAny {
  switch (section) {
    case 'server':
      return serverSchema;
    case 'collection':
      return collectionSchema;
    case 'notifications':
      return notificationsSchema;
    case 'alerts':
      return alertsSchema;
    case 'dockerHosts':
      return z.array(dockerHostSchema);
    case 'checks':
      return z.array(checkSchema);
  }
}

/** Rejects duplicate ids before they reach the runtime and shadow each other. */
function assertUniqueIds(section: Section, value: unknown): void {
  if (section !== 'dockerHosts' && section !== 'checks') return;
  const ids = (value as Array<{ id?: string }>).map((v) => v.id).filter(Boolean) as string[];
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) throw new ValidationError(`Duplicate id "${id}" in ${section}`);
    seen.add(id);
  }
}

/** Secret-bearing paths per section, encrypted on the way into the database. */
function encryptSectionSecrets(section: Section, value: unknown): unknown {
  return mapSectionSecrets(section, value, encryptSecret);
}

/** The inverse, applied when settings are loaded for use. */
function decryptSectionSecrets(section: Section, value: unknown): unknown {
  return mapSectionSecrets(section, value, decryptSecret);
}

function mapSectionSecrets(section: Section, value: unknown, fn: (s: string) => string): unknown {
  if (section === 'notifications') {
    const v = value as Config['notifications'];
    return {
      ...v,
      channels: v.channels.map((c) =>
        c.type === 'discord' ? { ...c, webhookUrl: fn(c.webhookUrl) } : { ...c, botToken: fn(c.botToken) },
      ),
    };
  }

  if (section === 'dockerHosts') {
    const hosts = value as Config['dockerHosts'];
    return hosts.map((h) =>
      h.metrics.provider === 'node-exporter' && h.metrics.password
        ? { ...h, metrics: { ...h.metrics, password: fn(h.metrics.password) } }
        : h,
    );
  }

  if (section === 'checks') {
    const checks = value as Config['checks'];
    return checks.map((c) => {
      if (c.type !== 'http' || Object.keys(c.headers).length === 0) return c;
      // Headers routinely carry API keys, so the whole map is treated as secret.
      const headers = Object.fromEntries(Object.entries(c.headers).map(([k, val]) => [k, fn(val)]));
      return { ...c, headers };
    });
  }

  return value;
}

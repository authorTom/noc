import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { createLogger } from './logger.ts';

const log = createLogger('crypto');

/**
 * Envelope encryption for secrets stored in the database — webhook URLs, bot
 * tokens, exporter passwords.
 *
 * The key lives in the environment, so this does not protect against someone
 * who already has the running container. What it does protect is everything
 * that leaves the box without the environment: volume snapshots, database
 * backups, a stolen disk. Those are the realistic ways a home-lab token leaks.
 */

const PREFIX = 'enc.v1';
const SALT = 'noc-secret-encryption-v1';

let cachedKey: Buffer | null = null;

/** Must be called once at startup, before any encrypt/decrypt. */
export function initSecretKey(material: string): void {
  if (!material) throw new Error('Cannot derive a secret key from an empty value');
  cachedKey = scryptSync(material, SALT, 32);
}

function key(): Buffer {
  if (!cachedKey) throw new Error('Secret key not initialised — call initSecretKey() first');
  return cachedKey;
}

/** Returns `enc.v1.<iv>.<tag>.<ciphertext>`, all base64url. */
export function encryptSecret(plaintext: string): string {
  if (!plaintext) return '';
  if (isEncrypted(plaintext)) return plaintext;

  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();

  return [PREFIX, iv.toString('base64url'), tag.toString('base64url'), ciphertext.toString('base64url')].join('.');
}

/**
 * Decrypts a value produced by `encryptSecret`. Values that were never
 * encrypted — anything seeded from YAML or the environment — pass through
 * unchanged, so upgrading an existing install needs no migration.
 */
export function decryptSecret(value: string): string {
  if (!value || !isEncrypted(value)) return value;

  // The prefix itself contains a dot, so strip it before splitting rather
  // than counting segments across the whole string.
  const parts = value.slice(PREFIX.length + 1).split('.');
  if (parts.length !== 3) {
    log.warn('malformed encrypted value, treating as empty');
    return '';
  }
  const [ivB64, tagB64, dataB64] = parts as [string, string, string];

  try {
    const decipher = createDecipheriv('aes-256-gcm', key(), Buffer.from(ivB64, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64url')), decipher.final()]).toString('utf8');
  } catch {
    // Almost always means NOC_SECRET_KEY changed since the value was written.
    log.error('could not decrypt a stored secret — has NOC_SECRET_KEY changed? Re-enter it in Settings.');
    return '';
  }
}

export function isEncrypted(value: string): boolean {
  return typeof value === 'string' && value.startsWith(`${PREFIX}.`);
}

/** Placeholder sent to the browser in place of a stored secret. */
export const SECRET_MASK = '••••••••';

/**
 * Secrets are write-only over the API: the client receives `SECRET_MASK` and
 * sends it back untouched when the user did not change the field.
 */
export function resolveSecretUpdate(submitted: string | undefined, existing: string): string {
  if (submitted === undefined) return existing;
  if (submitted === SECRET_MASK) return existing;
  if (submitted === '') return '';
  return encryptSecret(submitted);
}

/** True if a secret is set, without revealing it. */
export function hasSecret(value: string | undefined): boolean {
  return typeof value === 'string' && value.length > 0;
}

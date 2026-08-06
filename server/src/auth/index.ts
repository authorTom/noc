import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { getMeta, setMeta, type DB } from '../db/index.ts';
import { createLogger } from '../util/logger.ts';
import type { Config } from '../config.ts';

const log = createLogger('auth');

export const SESSION_COOKIE = 'noc_session';

interface TokenPayload {
  sub: string;
  iat: number;
  exp: number;
}

/**
 * Single-user session auth: bcrypt for the password, a compact HMAC-signed
 * token in an httpOnly cookie for the session. Written directly against
 * node:crypto rather than pulling in a JWT library for one algorithm.
 */
export class AuthService {
  readonly enabled: boolean;
  readonly username: string;
  private passwordHash: string;
  private readonly secret: Buffer;
  private readonly ttlMs: number;
  /** Rate limiter state, keyed by client IP. */
  private attempts = new Map<string, { count: number; resetAt: number }>();

  constructor(cfg: Config, db: DB) {
    this.enabled = cfg.auth.enabled;
    this.username = cfg.auth.username;
    this.ttlMs = cfg.auth.sessionTtlHours * 3600_000;

    // A generated secret is persisted so restarts don't log everyone out.
    let secret = cfg.auth.jwtSecret || getMeta(db, 'jwt_secret');
    if (!secret) {
      secret = randomBytes(32).toString('hex');
      setMeta(db, 'jwt_secret', secret);
      log.info('generated a new session signing secret');
    }
    this.secret = Buffer.from(secret, 'utf8');

    if (cfg.auth.passwordHash) {
      this.passwordHash = cfg.auth.passwordHash;
    } else if (cfg.auth.password) {
      this.passwordHash = bcrypt.hashSync(cfg.auth.password, 12);
      log.warn('NOC_PASSWORD was hashed at startup — prefer NOC_PASSWORD_HASH so the plaintext never reaches the container');
    } else {
      const stored = getMeta(db, 'password_hash');
      this.passwordHash = stored ?? '';
    }

    if (this.enabled && !this.passwordHash) {
      // Fail loudly rather than silently serving an unauthenticated dashboard.
      throw new Error(
        'Authentication is enabled but no password is set. Set NOC_PASSWORD_HASH (recommended) or NOC_PASSWORD, ' +
          'or set NOC_AUTH_ENABLED=false if something else in front handles auth.',
      );
    }
    if (!this.enabled) log.warn('authentication is DISABLED — anyone who can reach this port has full control');
  }

  /** Returns a signed session token, or null when the credentials are wrong. */
  login(username: string, password: string, clientIp: string): string | null {
    if (this.isRateLimited(clientIp)) throw new Error('Too many failed attempts. Try again in a few minutes.');

    // Compare both even on a username mismatch so timing doesn't leak it.
    const userOk = safeEqual(username, this.username);
    const passOk = bcrypt.compareSync(password, this.passwordHash);

    if (!userOk || !passOk) {
      this.recordFailure(clientIp);
      return null;
    }

    this.attempts.delete(clientIp);
    return this.sign({ sub: username, iat: Date.now(), exp: Date.now() + this.ttlMs });
  }

  changePassword(db: DB, currentPassword: string, newPassword: string): void {
    if (!bcrypt.compareSync(currentPassword, this.passwordHash)) throw new Error('Current password is incorrect');
    if (newPassword.length < 8) throw new Error('New password must be at least 8 characters');
    this.passwordHash = bcrypt.hashSync(newPassword, 12);
    setMeta(db, 'password_hash', this.passwordHash);
    log.info('password changed');
  }

  verify(token: string | undefined): TokenPayload | null {
    if (!this.enabled) return { sub: 'anonymous', iat: 0, exp: Number.MAX_SAFE_INTEGER };
    if (!token) return null;

    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [body, signature] = parts as [string, string];

    const expected = this.hmac(body);
    if (!safeEqual(signature, expected)) return null;

    try {
      const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as TokenPayload;
      if (typeof payload.exp !== 'number' || payload.exp < Date.now()) return null;
      return payload;
    } catch {
      return null;
    }
  }

  get cookieMaxAgeSeconds(): number {
    return Math.floor(this.ttlMs / 1000);
  }

  private sign(payload: TokenPayload): string {
    const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    return `${body}.${this.hmac(body)}`;
  }

  private hmac(body: string): string {
    return createHmac('sha256', this.secret).update(body).digest('base64url');
  }

  private isRateLimited(ip: string): boolean {
    const entry = this.attempts.get(ip);
    if (!entry) return false;
    if (Date.now() > entry.resetAt) {
      this.attempts.delete(ip);
      return false;
    }
    return entry.count >= 8;
  }

  private recordFailure(ip: string): void {
    const now = Date.now();
    const entry = this.attempts.get(ip);
    if (!entry || now > entry.resetAt) {
      this.attempts.set(ip, { count: 1, resetAt: now + 15 * 60_000 });
      return;
    }
    entry.count++;
  }
}

/** Constant-time string comparison that tolerates differing lengths. */
function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    // Still burn a comparison so the length difference isn't the fast path.
    timingSafeEqual(bufA, bufA);
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

export function hashPassword(password: string): string {
  return bcrypt.hashSync(password, 12);
}

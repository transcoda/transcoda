import crypto from 'node:crypto';
import type { Database } from '../db/open.ts';
import {
  deleteExpiredSessions,
  deleteSession,
  deleteSessionsForUser,
  findSession,
  insertSession,
  type SessionMethod,
  touchSession,
} from '../db/repos/sessions.ts';
import { OIDC_DEFAULT_SESSION_DAYS } from '../platform/oidc-config.ts';

const DAY_MS = 24 * 3600 * 1000;
export const SESSION_TTL_MS = 30 * DAY_MS;
export const SESSION_TOUCH_INTERVAL_MS = 3600 * 1000;

const SESSION_ID_RE = /^[A-Za-z0-9_-]{43}$/;

export function hashSessionId(id: string): string {
  return crypto.createHash('sha256').update(id).digest('hex');
}

export class SessionService {
  /**
   * How long a single sign-on session lasts. It never slides, so disabling someone at the
   * provider takes effect within that time (docs/users.md, "Single sign-on"); signing in again is
   * one click.
   */
  readonly ssoTtlMs: number;

  constructor(
    private readonly db: Database,
    private readonly now: () => Date = () => new Date(),
    /** TRANSCODA_OIDC_SESSION_DAYS (default 7). */
    ssoSessionDays: number = OIDC_DEFAULT_SESSION_DAYS,
  ) {
    this.ssoTtlMs = ssoSessionDays * DAY_MS;
  }

  /**
   * A new session: 30 days and sliding after a password, an invite or a reset (`local`); a fixed
   * `ssoTtlMs` after single sign-on (`oidc`).
   */
  create(userId: string, method: SessionMethod = 'local'): { id: string; expiresAt: Date } {
    const id = crypto.randomBytes(32).toString('base64url');
    const now = this.now();
    const ttl = method === 'oidc' ? this.ssoTtlMs : SESSION_TTL_MS;
    const expiresAt = new Date(now.getTime() + ttl);
    insertSession(this.db, {
      idHash: hashSessionId(id),
      userId,
      now,
      expiresAt: expiresAt.toISOString(),
      method,
    });
    return { id, expiresAt };
  }

  /**
   * Returns the session owner, or null. When this call slid the expiry (used after the touch
   * interval), `renewedExpiresAt` carries the new expiry so the caller can refresh the cookie.
   */
  verify(id: string): { userId: string; idHash: string; renewedExpiresAt?: Date } | null {
    if (!SESSION_ID_RE.test(id)) return null;
    const idHash = hashSessionId(id);
    const row = findSession(this.db, idHash);
    if (!row) return null;
    const now = this.now();
    if (row.expiresAt <= now.toISOString()) return null;
    // An SSO session ends at its fixed time: it never slides.
    if (
      row.method === 'local' &&
      now.getTime() - Date.parse(row.lastSeenAt) > SESSION_TOUCH_INTERVAL_MS
    ) {
      const renewedExpiresAt = new Date(now.getTime() + SESSION_TTL_MS);
      touchSession(this.db, idHash, {
        lastSeenAt: now.toISOString(),
        expiresAt: renewedExpiresAt.toISOString(),
      });
      return { userId: row.userId, idHash, renewedExpiresAt };
    }
    return { userId: row.userId, idHash };
  }

  /**
   * The owner of a session that is still live, by its hash, or null. Unlike `verify` it never slides
   * the expiry: an open event stream checks its session with it (rpc/recheck.ts).
   */
  ownerOf(idHash: string): string | null {
    const row = findSession(this.db, idHash);
    if (!row || row.expiresAt <= this.now().toISOString()) return null;
    return row.userId;
  }

  revoke(id: string): void {
    deleteSession(this.db, hashSessionId(id));
  }

  revokeAllForUser(userId: string): number {
    return deleteSessionsForUser(this.db, userId);
  }

  purgeExpired(): number {
    return deleteExpiredSessions(this.db, this.now());
  }
}

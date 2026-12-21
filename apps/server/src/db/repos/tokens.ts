import type { ApiToken } from '@transcoda/contract';
import type { TokenScope } from '@transcoda/shared';
import type { Database } from '../open.ts';

export interface TokenRow {
  id: string;
  userId: string;
  name: string;
  tokenHash: string;
  scopes: TokenScope[];
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

interface RawToken {
  id: string;
  user_id: string;
  name: string;
  token_hash: string;
  scopes: string;
  created_at: string;
  expires_at: string | null;
  last_used_at: string | null;
  revoked_at: string | null;
}

const fromRaw = (r: RawToken): TokenRow => ({
  id: r.id,
  userId: r.user_id,
  name: r.name,
  tokenHash: r.token_hash,
  scopes: JSON.parse(r.scopes) as TokenScope[],
  createdAt: r.created_at,
  expiresAt: r.expires_at,
  lastUsedAt: r.last_used_at,
  revokedAt: r.revoked_at,
});

/** The token as the API shows it; `granted` is what its owner's role grants now. */
export function toApiToken(row: TokenRow, granted: readonly TokenScope[]): ApiToken {
  return {
    id: row.id,
    name: row.name,
    scopes: row.scopes,
    effectiveScopes: row.scopes.filter((s) => granted.includes(s)),
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    lastUsedAt: row.lastUsedAt,
    revokedAt: row.revokedAt,
  };
}

export function insertToken(db: Database, row: TokenRow): void {
  db.prepare(
    `INSERT INTO api_tokens (id, user_id, name, token_hash, scopes, created_at, expires_at, last_used_at, revoked_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    row.id,
    row.userId,
    row.name,
    row.tokenHash,
    JSON.stringify(row.scopes),
    row.createdAt,
    row.expiresAt,
    row.lastUsedAt,
    row.revokedAt,
  );
}

export function findTokenByHash(db: Database, tokenHash: string): TokenRow | null {
  const r = db.prepare('SELECT * FROM api_tokens WHERE token_hash = ?').get(tokenHash) as
    | RawToken
    | undefined;
  return r ? fromRaw(r) : null;
}

export function findTokenById(db: Database, id: string): TokenRow | null {
  const r = db.prepare('SELECT * FROM api_tokens WHERE id = ?').get(id) as RawToken | undefined;
  return r ? fromRaw(r) : null;
}

/** Not a worker's token: those belong to Settings → Workers, not to the API tokens page. */
const NOT_WORKER = `NOT EXISTS (SELECT 1 FROM json_each(api_tokens.scopes) WHERE value = 'worker')`;

/** The user's API tokens, newest first; a worker's token is not one of them. */
export function listTokens(db: Database, userId: string): TokenRow[] {
  const rows = db
    .prepare(
      `SELECT * FROM api_tokens WHERE user_id = ? AND ${NOT_WORKER} ORDER BY created_at DESC, id`,
    )
    .all(userId) as RawToken[];
  return rows.map(fromRaw);
}

/**
 * Revokes an API token owned by `userId`; false if it does not exist, is not theirs, is a worker's
 * token, or is already revoked.
 */
export function revokeToken(db: Database, id: string, userId: string, now: Date): boolean {
  return (
    db
      .prepare(
        `UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL AND ${NOT_WORKER}`,
      )
      .run(now.toISOString(), id, userId).changes > 0
  );
}

/**
 * Revokes every API token of `userId` not revoked yet; returns how many it revoked. A worker's
 * token is not one of them: removing the worker revokes it (docs/workers.md).
 */
export function revokeTokensOfUser(db: Database, userId: string, now: Date): number {
  return db
    .prepare(
      `UPDATE api_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL AND ${NOT_WORKER}`,
    )
    .run(now.toISOString(), userId).changes;
}

export function touchTokenLastUsed(db: Database, id: string, now: Date): void {
  db.prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?').run(now.toISOString(), id);
}

/** A token's name, or null when there is no such token. */
export function findTokenName(db: Database, id: string): string | null {
  const r = db.prepare('SELECT name FROM api_tokens WHERE id = ?').get(id) as
    | { name: string }
    | undefined;
  return r?.name ?? null;
}

/**
 * Sets `last_used_at` on a token never used before; true only for the call that set it, so a
 * token's first use is recorded once even when two requests race.
 */
export function markTokenFirstUse(db: Database, id: string, now: Date): boolean {
  return (
    db
      .prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ? AND last_used_at IS NULL')
      .run(now.toISOString(), id).changes > 0
  );
}

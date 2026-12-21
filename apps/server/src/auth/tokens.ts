import crypto from 'node:crypto';
import type {
  ApiToken,
  AuditVia,
  TokenCreateInput,
  TokenCreateOutput,
  User,
} from '@transcoda/contract';
import {
  isTokenScope,
  permissionsOf,
  type TokenScope,
  tokenScopesOf,
  WORKER_SCOPE,
} from '@transcoda/shared';
import type { Database } from '../db/open.ts';
import {
  findTokenByHash,
  findTokenById,
  insertToken,
  listTokens,
  markTokenFirstUse,
  revokeToken,
  type TokenRow,
  toApiToken,
  touchTokenLastUsed,
} from '../db/repos/tokens.ts';
import { findUserById } from '../db/repos/users.ts';
import { findWorkerByTokenId, type WorkerRow } from '../db/repos/workers.ts';
import { type AuditService, tokenActor } from './audit.ts';

export const TOKEN_PREFIX = 'tcd_';
export const TOKEN_TOUCH_INTERVAL_MS = 60 * 1000;

const TOKEN_RE = /^tcd_[A-Za-z0-9_-]{43}$/;

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function generateToken(): { token: string; tokenHash: string } {
  const token = TOKEN_PREFIX + crypto.randomBytes(32).toString('base64url');
  return { token, tokenHash: hashToken(token) };
}

/** Cheap shape check (prefix, exact length, base64url charset) before hashing or touching the DB. */
export function looksLikeToken(value: string): boolean {
  return TOKEN_RE.test(value);
}

export function hasScope(scopes: TokenScope[], required: TokenScope): boolean {
  return scopes.includes(required);
}

/**
 * A worker's token (scope `worker`, docs/workers.md): accepted by the worker routes only, so
 * everywhere else it is no token at all.
 */
function isWorkerToken(row: TokenRow): boolean {
  return (row.scopes as readonly string[]).includes(WORKER_SCOPE);
}

/** Defence in depth: drop scopes that are not (or no longer) known. */
function clean(row: TokenRow): TokenRow {
  return { ...row, scopes: row.scopes.filter(isTokenScope) };
}

/** The token would hold a scope its owner's role does not grant. */
export class TokenScopeNotAllowedError extends Error {
  constructor(readonly scopes: TokenScope[]) {
    super(`Your role can't give a token ${scopes.map((s) => `"${s}"`).join(', ')}`);
    this.name = 'TokenScopeNotAllowedError';
  }
}

export class InvalidTokenExpiryError extends Error {
  constructor(message = 'expiresAt must be a valid date in the future') {
    super(message);
    this.name = 'InvalidTokenExpiryError';
  }
}

/** Where a bearer was used: the client's address and the door it came through. */
export interface TokenUse {
  ip: string | null;
  via: Exclude<AuditVia, 'session'>;
}

export class TokenService {
  constructor(
    private readonly db: Database,
    private readonly now: () => Date = () => new Date(),
    /** Records a token's first use (`token.first_used`); none in unit tests that need no log. */
    private readonly audit?: AuditService,
  ) {}

  /** A new token; never with a scope beyond what the owner's role grants (`tokenScopesOf`). */
  create(userId: string, input: TokenCreateInput): TokenCreateOutput {
    const owner = findUserById(this.db, userId);
    const allowed = owner ? tokenScopesOf(owner.role) : [];
    const beyond = input.scopes.filter((s) => !allowed.includes(s));
    if (beyond.length > 0) throw new TokenScopeNotAllowedError(beyond);
    const now = this.now();
    let expiresAt: string | null = null;
    if (input.expiresAt) {
      const d = new Date(input.expiresAt);
      if (Number.isNaN(d.getTime()) || d.getTime() <= now.getTime()) {
        throw new InvalidTokenExpiryError();
      }
      // Normalise so lexicographic comparison with toISOString() timestamps is valid.
      expiresAt = d.toISOString();
    }
    const { token, tokenHash } = generateToken();
    const row: TokenRow = {
      id: crypto.randomUUID(),
      userId,
      name: input.name,
      tokenHash,
      scopes: [...input.scopes],
      createdAt: now.toISOString(),
      expiresAt,
      lastUsedAt: null,
      revokedAt: null,
    };
    insertToken(this.db, row);
    return { ...toApiToken(row, allowed), token };
  }

  /** The user's tokens, each with the scopes in effect under the user's role now. */
  list(userId: string): ApiToken[] {
    const owner = findUserById(this.db, userId);
    const granted = owner ? tokenScopesOf(owner.role) : [];
    return listTokens(this.db, userId).map((r) => toApiToken(clean(r), granted));
  }

  revoke(userId: string, id: string): boolean {
    return revokeToken(this.db, id, userId, this.now());
  }

  /**
   * The token's user and effective scopes, or null. Effective: the token's scopes that its owner's
   * role grants now, so a user whose role narrows has narrower tokens at once. `use` says where it
   * was used: the first successful use of a token is recorded in the audit log with it.
   */
  authenticate(
    bearer: string,
    use?: TokenUse,
  ): { user: User; tokenId: string; tokenName: string; scopes: TokenScope[] } | null {
    if (!looksLikeToken(bearer)) return null;
    const found = findTokenByHash(this.db, hashToken(bearer));
    if (!found || isWorkerToken(found)) return null;
    const row = clean(found);
    const now = this.now();
    const live = this.live(row);
    if (!live) return null;
    const { user, scopes } = live;
    if (row.lastUsedAt === null) {
      if (markTokenFirstUse(this.db, row.id, now)) {
        this.audit?.record({
          action: 'token.first_used',
          actor: tokenActor(user, row),
          via: use?.via ?? null,
          ip: use?.ip ?? null,
          target: { kind: 'token', id: row.id, name: row.name },
          details: { scopes: row.scopes },
        });
      }
    } else if (now.getTime() - Date.parse(row.lastUsedAt) > TOKEN_TOUCH_INTERVAL_MS) {
      touchTokenLastUsed(this.db, row.id, now);
    }
    return { user, tokenId: row.id, tokenName: row.name, scopes };
  }

  /**
   * A token's owner and effective scopes now, by its id, or null when it is revoked, expired or
   * gone or its owner is disabled. Unlike `authenticate` it records no use: an open event stream
   * checks its token with it (rpc/recheck.ts).
   */
  recheck(id: string): { user: User; scopes: TokenScope[] } | null {
    const found = findTokenById(this.db, id);
    return found && !isWorkerToken(found) ? this.live(clean(found)) : null;
  }

  /**
   * A new token for a worker the caller (`userId`) is adding: scope `worker` alone. The caller
   * binds it to the worker's row (`workers.token_id`) in the same transaction. Shown once.
   */
  createForWorker(userId: string, workerName: string): { id: string; token: string } {
    const { token, tokenHash } = generateToken();
    const id = crypto.randomUUID();
    insertToken(this.db, {
      id,
      userId,
      name: `Worker: ${workerName}`,
      tokenHash,
      // Stored as the database keeps every scope list; `worker` is no TokenScope (see isWorkerToken).
      scopes: [WORKER_SCOPE] as unknown as TokenScope[],
      createdAt: this.now().toISOString(),
      expiresAt: null,
      lastUsedAt: null,
      revokedAt: null,
    });
    return { id, token };
  }

  /**
   * The worker a bearer belongs to, for the worker routes; null for any other token. The token
   * holds the `worker` scope alone, is not revoked or expired, is bound to a worker, and the admin
   * who added the worker may still manage workers (`settings:write`): a worker's token never does
   * more than its owner's role, as any token. A disabled worker is still found; the routes decide
   * what it may do.
   */
  authenticateWorker(bearer: string): { worker: WorkerRow; tokenId: string } | null {
    if (!looksLikeToken(bearer)) return null;
    const row = findTokenByHash(this.db, hashToken(bearer));
    if (!row) return null;
    if (row.scopes.length !== 1 || !isWorkerToken(row)) return null;
    if (row.revokedAt !== null) return null;
    if (row.expiresAt !== null && row.expiresAt <= this.now().toISOString()) return null;
    const owner = findUserById(this.db, row.userId);
    if (!owner || !permissionsOf(owner.role).includes('settings:write')) return null;
    const worker = findWorkerByTokenId(this.db, row.id);
    return worker ? { worker, tokenId: row.id } : null;
  }

  /** The owner and effective scopes of a token that may be used now; null when it may not. */
  private live(row: TokenRow): { user: User; scopes: TokenScope[] } | null {
    if (row.revokedAt !== null) return null;
    if (row.expiresAt !== null && row.expiresAt <= this.now().toISOString()) return null;
    const user = findUserById(this.db, row.userId);
    if (!user) return null;
    const granted = tokenScopesOf(user.role);
    return { user, scopes: row.scopes.filter((s) => granted.includes(s)) };
  }
}

import type { UserLinkMethod } from '@transcoda/shared';
import type { Database } from '../open.ts';

/** `invite`: sets an invited account's first password. `reset`: replaces an account's password. */
export type UserLinkKind = 'invite' | 'reset';

/** A one-time link as stored: never its secret, only the secret's hash (the key). */
export interface UserLinkRow {
  userId: string;
  kind: UserLinkKind;
  /** `password`: using it sets a password. `sso`: it binds a single sign-on identity instead. */
  method: UserLinkMethod;
  createdAt: string;
  expiresAt: string;
  /** Using the link also revokes the account's API tokens. */
  revokeTokens: boolean;
}

interface RawLink {
  user_id: string;
  kind: UserLinkKind;
  method: string;
  created_at: string;
  expires_at: string;
  revoke_tokens: number;
}

const toLink = (r: RawLink): UserLinkRow => ({
  userId: r.user_id,
  kind: r.kind,
  method: r.method === 'sso' ? 'sso' : 'password',
  createdAt: r.created_at,
  expiresAt: r.expires_at,
  revokeTokens: r.revoke_tokens === 1,
});

const COLUMNS = 'user_id, kind, method, created_at, expires_at, revoke_tokens';

/** A new link for `userId`; every other link of the account is deleted, so only this one works. */
export function replaceUserLink(
  db: Database,
  link: UserLinkRow & { tokenHash: string; createdBy: string | null },
): void {
  db.transaction(() => {
    deleteUserLinks(db, link.userId);
    db.prepare(
      `INSERT INTO user_links (token_hash, user_id, kind, method, created_at, created_by, expires_at, revoke_tokens)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      link.tokenHash,
      link.userId,
      link.kind,
      link.method,
      link.createdAt,
      link.createdBy,
      link.expiresAt,
      link.revokeTokens ? 1 : 0,
    );
  })();
}

/** Drops every link of the account (disabled, or a link was used). */
export function deleteUserLinks(db: Database, userId: string): number {
  return db.prepare('DELETE FROM user_links WHERE user_id = ?').run(userId).changes;
}

/**
 * Drops every link `userId` issued: an admin who loses `users:manage` (disabled, or given a role
 * without it) must not keep a way in for anyone. Links from the command line have no issuer.
 */
export function deleteUserLinksIssuedBy(db: Database, userId: string): number {
  return db.prepare('DELETE FROM user_links WHERE created_by = ?').run(userId).changes;
}

/**
 * The link with this secret's hash when it can still be used: not used, not expired. A lookup by
 * the hash's primary key: the hash of a guessed secret says nothing about the stored ones.
 */
export function findOpenUserLink(db: Database, tokenHash: string, now: Date): UserLinkRow | null {
  const row = db
    .prepare(
      `SELECT ${COLUMNS} FROM user_links
       WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?`,
    )
    .get(tokenHash, now.toISOString()) as RawLink | undefined;
  return row ? toLink(row) : null;
}

/**
 * Marks the link used if it still was open; false when it was not (used meanwhile, expired, or
 * replaced). The one statement that decides, so two requests can't both use a link.
 */
export function consumeUserLink(db: Database, tokenHash: string, now: Date): boolean {
  const at = now.toISOString();
  return (
    db
      .prepare(
        `UPDATE user_links SET used_at = ?
         WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?`,
      )
      .run(at, tokenHash, at).changes === 1
  );
}

/** Each account's open link (unused, unexpired), by user id. */
export function openUserLinks(db: Database, now: Date): Map<string, UserLinkRow> {
  const rows = db
    .prepare(
      `SELECT ${COLUMNS} FROM user_links
       WHERE used_at IS NULL AND expires_at > ? ORDER BY created_at`,
    )
    .all(now.toISOString()) as RawLink[];
  return new Map(rows.map((r) => [r.user_id, toLink(r)]));
}

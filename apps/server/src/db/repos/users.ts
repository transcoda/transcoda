import type { User } from '@transcoda/contract';
import { isRoleId, type RoleId } from '@transcoda/shared';
import type { Database } from '../open.ts';

export type UserWithHash = User & { passwordHash: string };

/** How an account signs in (`user_identities`): a password today, OIDC later (#238). */
export type IdentityProvider = 'local';

interface UserRow {
  id: string;
  username: string;
  password_hash: string;
  role: string;
  disabled_at: string | null;
  created_at: string;
}

/**
 * A role id the registry no longer knows (a role removed in a later version) reads as the least
 * role: the account keeps reading, and the contract's enum holds.
 */
const roleOf = (role: string): RoleId => (isRoleId(role) ? role : 'viewer');

export function toUser(row: UserRow): User {
  return { id: row.id, username: row.username, role: roleOf(row.role), createdAt: row.created_at };
}

const toUserWithHash = (row: UserRow): UserWithHash => ({
  ...toUser(row),
  passwordHash: row.password_hash,
});

export function countUsers(db: Database): number {
  const row = db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number };
  return row.n;
}

/** A new account that signs in with its password (a `local` identity). */
export function createUser(
  db: Database,
  input: { username: string; passwordHash: string; role: RoleId },
  now: Date,
): UserWithHash {
  const row: UserRow = {
    id: crypto.randomUUID(),
    username: input.username,
    password_hash: input.passwordHash,
    role: input.role,
    disabled_at: null,
    created_at: now.toISOString(),
  };
  db.transaction(() => {
    db.prepare(
      `INSERT INTO users (id, username, password_hash, role, created_at)
       VALUES (@id, @username, @password_hash, @role, @created_at)`,
    ).run(row);
    addIdentity(db, row.id, 'local', row.id, now);
  })();
  return toUserWithHash(row);
}

function addIdentity(
  db: Database,
  userId: string,
  provider: IdentityProvider,
  subject: string,
  now: Date,
): void {
  db.prepare(
    'INSERT INTO user_identities (user_id, provider, subject, created_at) VALUES (?, ?, ?, ?)',
  ).run(userId, provider, subject, now.toISOString());
}

/** Whether the account signs in through `provider` (a password: `local`). */
export function hasIdentity(db: Database, userId: string, provider: IdentityProvider): boolean {
  return (
    db
      .prepare('SELECT 1 FROM user_identities WHERE user_id = ? AND provider = ? LIMIT 1')
      .get(userId, provider) !== undefined
  );
}

/** An enabled account by name (case-insensitive); null when there is none or it is disabled. */
export function findUserByUsername(db: Database, username: string): UserWithHash | null {
  const row = db
    .prepare('SELECT * FROM users WHERE username = ? AND disabled_at IS NULL')
    .get(username) as UserRow | undefined;
  return row ? toUserWithHash(row) : null;
}

/**
 * An enabled account; null when there is none or it is disabled, so a disabled account's
 * sessions and tokens stop at once.
 */
export function findUserById(db: Database, id: string): User | null {
  const row = db.prepare('SELECT * FROM users WHERE id = ? AND disabled_at IS NULL').get(id) as
    | UserRow
    | undefined;
  return row ? toUser(row) : null;
}

/** An account's name, disabled or not (records keep naming who did something); null when gone. */
export function usernameOf(db: Database, id: string): string | null {
  const row = db.prepare('SELECT username FROM users WHERE id = ?').get(id) as
    | { username: string }
    | undefined;
  return row?.username ?? null;
}

export function updatePasswordHash(db: Database, id: string, passwordHash: string): void {
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(passwordHash, id);
}

/** The newest release whose notes the person has seen; null before their first look. */
export function getSeenVersion(db: Database, id: string): string | null {
  const row = db.prepare('SELECT seen_version FROM users WHERE id = ?').get(id) as
    | { seen_version: string | null }
    | undefined;
  return row?.seen_version ?? null;
}

export function setSeenVersion(db: Database, id: string, version: string): void {
  db.prepare('UPDATE users SET seen_version = ? WHERE id = ?').run(version, id);
}

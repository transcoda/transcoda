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
  last_sign_in_at: string | null;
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
    last_sign_in_at: null,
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

/**
 * An invited account: a name and a role, no sign-in method yet (no `user_identities` row), so it
 * can't sign in until its invite link sets a password. Throws `SQLITE_CONSTRAINT_UNIQUE` when the
 * name is taken (case-insensitive).
 */
export function createInvitedUser(
  db: Database,
  input: { username: string; role: RoleId },
  now: Date,
): User {
  const row: UserRow = {
    id: crypto.randomUUID(),
    username: input.username,
    // Never matches a password: no argon2 hash is empty, and sign-in needs a `local` identity.
    password_hash: '',
    role: input.role,
    disabled_at: null,
    last_sign_in_at: null,
    created_at: now.toISOString(),
  };
  db.prepare(
    `INSERT INTO users (id, username, password_hash, role, created_at)
     VALUES (@id, @username, @password_hash, @role, @created_at)`,
  ).run(row);
  return toUser(row);
}

export function addIdentity(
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

/**
 * Replaces the hash only while it is still `expected`; false when it changed meanwhile (a reset
 * landed), so a rehash after a slow verify never writes the old password back.
 */
export function replacePasswordHash(
  db: Database,
  id: string,
  expected: string,
  next: string,
): boolean {
  return (
    db
      .prepare('UPDATE users SET password_hash = ? WHERE id = ? AND password_hash = ?')
      .run(next, id, expected).changes === 1
  );
}

/** The enabled account's password hash now; null when it is gone or disabled. */
export function currentPasswordHash(db: Database, id: string): string | null {
  const row = db
    .prepare('SELECT password_hash FROM users WHERE id = ? AND disabled_at IS NULL')
    .get(id) as { password_hash: string } | undefined;
  return row ? row.password_hash : null;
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

/** An account as the Users page and the reset command see it: disabled or not. */
export interface AccountRow {
  user: User;
  disabledAt: string | null;
  lastSignInAt: string | null;
  /** Its sign-in methods (`user_identities.provider`), sorted; empty for an invited account. */
  providers: string[];
}

const toAccount = (row: UserRow & { providers: string | null }): AccountRow => ({
  user: toUser(row),
  disabledAt: row.disabled_at,
  lastSignInAt: row.last_sign_in_at,
  providers: row.providers === null ? [] : row.providers.split(',').sort(),
});

const ACCOUNT_SELECT = `SELECT users.*,
  (SELECT group_concat(provider) FROM user_identities WHERE user_id = users.id) AS providers
  FROM users`;

/** Every account, disabled ones too, oldest first. */
export function listAccounts(db: Database): AccountRow[] {
  const rows = db.prepare(`${ACCOUNT_SELECT} ORDER BY created_at, username`).all() as (UserRow & {
    providers: string | null;
  })[];
  return rows.map(toAccount);
}

/** One account by id, disabled or not; null when there is none. */
export function findAccount(db: Database, id: string): AccountRow | null {
  const row = db.prepare(`${ACCOUNT_SELECT} WHERE id = ?`).get(id) as
    | (UserRow & { providers: string | null })
    | undefined;
  return row ? toAccount(row) : null;
}

/** One account by name (case-insensitive), disabled or not; null when there is none. */
export function findAccountByUsername(db: Database, username: string): AccountRow | null {
  const row = db.prepare(`${ACCOUNT_SELECT} WHERE username = ?`).get(username) as
    | (UserRow & { providers: string | null })
    | undefined;
  return row ? toAccount(row) : null;
}

export function setRole(db: Database, id: string, role: RoleId): void {
  db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, id);
}

/** Disables the account (`at`), or enables it again (null). */
export function setDisabledAt(db: Database, id: string, at: string | null): void {
  db.prepare('UPDATE users SET disabled_at = ? WHERE id = ?').run(at, id);
}

export function setLastSignIn(db: Database, id: string, at: Date): void {
  db.prepare('UPDATE users SET last_sign_in_at = ? WHERE id = ?').run(at.toISOString(), id);
}

/**
 * Admins who can act today: enabled, and with a sign-in method (an invited admin who has not
 * chosen a password yet can't). The last of them can't be demoted or disabled.
 */
export function countActiveAdmins(db: Database): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n FROM users
       WHERE role = 'admin' AND disabled_at IS NULL
         AND EXISTS (SELECT 1 FROM user_identities WHERE user_id = users.id)`,
    )
    .get() as { n: number };
  return row.n;
}

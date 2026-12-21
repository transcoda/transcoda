import crypto from 'node:crypto';
import type { ManagedUser } from '@transcoda/contract';
import {
  permissionsOf,
  type RoleId,
  USER_LINK_DAYS_DEFAULT,
  USER_LINK_DAYS_MAX,
  USER_LINK_DAYS_MIN,
  type UserLinkMethod,
  userLinkPath,
} from '@transcoda/shared';
import { z } from 'zod';
import type { Database } from '../db/open.ts';
import { deleteSessionsForUser } from '../db/repos/sessions.ts';
import { getSettingOr, SETTING_DEFAULTS, SETTING_KEYS } from '../db/repos/settings.ts';
import { revokeTokensOfUser } from '../db/repos/tokens.ts';
import {
  consumeUserLink,
  deleteUserLinks,
  deleteUserLinksIssuedBy,
  findOpenUserLink,
  openUserLinks,
  replaceUserLink,
  type UserLinkKind,
  type UserLinkRow,
} from '../db/repos/user-links.ts';
import {
  type AccountRow,
  addIdentity,
  countActiveAdmins,
  findAccount,
  listAccounts,
  type RoleSource,
  setDisabledAt,
  setLastSignIn,
  setRole,
  setRoleSource,
  updatePasswordHash,
} from '../db/repos/users.ts';

/**
 * Accounts beyond the first (docs/dev/server-api.md, "Auth"): one-time links that set a password,
 * roles, disabling, and the rule that the server always keeps an admin who can sign in. The SQL is
 * in `db/repos/users.ts` and `db/repos/user-links.ts`; the procedures in `rpc/procedures/users.ts`
 * and `auth.ts`, and the reset command (`app/reset-admin.ts`) call these.
 */

/** A link's secret: this prefix and 32 random bytes in base64url (43 characters, 256 bits). */
const LINK_PREFIX = 'tcl_';
const DAY_MS = 24 * 60 * 60 * 1000;

/** The stored form of a link's secret. */
export function hashLinkToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/** Days a new link stays valid: `users.linkDays`, or the default when unset or not valid. */
export function linkDays(db: Database): number {
  try {
    return getSettingOr(
      db,
      SETTING_KEYS.userLinkDays,
      z.number().int().min(USER_LINK_DAYS_MIN).max(USER_LINK_DAYS_MAX),
      SETTING_DEFAULTS.userLinkDays,
    );
  } catch {
    return USER_LINK_DAYS_DEFAULT;
  }
}

/** A link just issued, with its secret: shown once, never stored. */
export interface IssuedLink {
  token: string;
  path: string;
  kind: UserLinkKind;
  method: UserLinkMethod;
  createdAt: string;
  expiresAt: string;
  revokeTokens: boolean;
}

/**
 * A new link for the account, replacing any it had: `invite` while it has no password (an invited
 * account, or one that signs in only elsewhere), else `reset`. `createdBy` is the admin; null from
 * the command line. `revokeTokens`: using the link also revokes the account's API tokens.
 * `method: 'sso'`: the link binds a single sign-on identity instead of setting a password.
 */
export function issueUserLink(
  db: Database,
  account: AccountRow,
  createdBy: string | null,
  now: Date,
  options: { revokeTokens?: boolean; method?: UserLinkMethod } = {},
): IssuedLink {
  const revokeTokens = options.revokeTokens ?? false;
  const method = options.method ?? 'password';
  const token = `${LINK_PREFIX}${crypto.randomBytes(32).toString('base64url')}`;
  const kind: UserLinkKind = account.providers.includes('local') ? 'reset' : 'invite';
  const createdAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + linkDays(db) * DAY_MS).toISOString();
  replaceUserLink(db, {
    tokenHash: hashLinkToken(token),
    userId: account.user.id,
    kind,
    method,
    createdAt,
    createdBy,
    expiresAt,
    revokeTokens,
  });
  return { token, path: userLinkPath(token), kind, method, createdAt, expiresAt, revokeTokens };
}

function statusOf(account: AccountRow): ManagedUser['status'] {
  if (account.disabledAt !== null) return 'disabled';
  return account.providers.length === 0 ? 'invited' : 'active';
}

function toManaged(account: AccountRow, link: UserLinkRow | null): ManagedUser {
  return {
    ...account.user,
    status: statusOf(account),
    disabledAt: account.disabledAt,
    lastSignInAt: account.lastSignInAt,
    signInMethods: account.providers,
    roleSource: account.roleSource,
    link:
      link === null || account.disabledAt !== null
        ? null
        : {
            kind: link.kind,
            method: link.method,
            createdAt: link.createdAt,
            expiresAt: link.expiresAt,
            revokeTokens: link.revokeTokens,
          },
  };
}

/** Every account for the Users page, oldest first, with its open link. */
export function listManagedUsers(db: Database, now: Date): ManagedUser[] {
  const links = openUserLinks(db, now);
  return listAccounts(db).map((a) => toManaged(a, links.get(a.user.id) ?? null));
}

export function managedUser(db: Database, id: string, now: Date): ManagedUser | null {
  const account = findAccount(db, id);
  return account ? toManaged(account, openUserLinks(db, now).get(id) ?? null) : null;
}

/** Why a change to an account was refused. */
export class AccountRefused extends Error {
  constructor(
    readonly reason: 'not-found' | 'last-admin' | 'self',
    message = reason,
  ) {
    super(message);
  }
}

/**
 * Refuses a change that leaves no enabled admin who can sign in. Runs inside the change's
 * transaction, after the change, so two admins demoting each other can't both pass.
 */
export function keepAnAdmin(db: Database): void {
  if (countActiveAdmins(db) === 0) throw new AccountRefused('last-admin');
}

/**
 * Ends the links an admin issued once they can no longer manage users: a link outlives the session
 * that made it, so an admin about to be removed could otherwise keep one for later.
 */
export function dropLinksIssuedBy(db: Database, account: AccountRow): void {
  if (account.disabledAt !== null || !permissionsOf(account.user.role).includes('users:manage')) {
    deleteUserLinksIssuedBy(db, account.user.id);
  }
}

export function refuseSelf(actorId: string | null, id: string): void {
  if (actorId === id) throw new AccountRefused('self');
}

/**
 * Sets the account's role; returns the role it had. `actorId` (the admin, null from the command
 * line or a sync from the provider's groups) can't change their own role. A role without
 * `users:manage` ends the links they issued. `source`, when given, is where the role comes from
 * from now on (an admin's change makes it `manual`).
 */
export function changeRole(
  db: Database,
  input: { actorId: string | null; id: string; role: RoleId; source?: RoleSource },
): RoleId {
  refuseSelf(input.actorId, input.id);
  return db.transaction(() => {
    const account = findAccount(db, input.id);
    if (!account) throw new AccountRefused('not-found');
    setRole(db, input.id, input.role);
    if (input.source !== undefined) setRoleSource(db, input.id, input.source);
    keepAnAdmin(db);
    dropLinksIssuedBy(db, { ...account, user: { ...account.user, role: input.role } });
    return account.user.role;
  })();
}

/**
 * Disables the account: it can't sign in, its sessions end now, its API tokens are refused from
 * their next request (`findUserById` skips it), its open link stops working, and so do the links
 * it issued for others. False when it was disabled already.
 */
export function disableAccount(
  db: Database,
  input: { actorId: string | null; id: string; now: Date },
): boolean {
  refuseSelf(input.actorId, input.id);
  return db.transaction(() => {
    const account = findAccount(db, input.id);
    if (!account) throw new AccountRefused('not-found');
    if (account.disabledAt !== null) return false;
    setDisabledAt(db, input.id, input.now.toISOString());
    keepAnAdmin(db);
    deleteSessionsForUser(db, input.id);
    deleteUserLinks(db, input.id);
    deleteUserLinksIssuedBy(db, input.id);
    return true;
  })();
}

/** Enables a disabled account; its API tokens that have not expired work again. False when it was enabled. */
export function enableAccount(db: Database, id: string): boolean {
  return db.transaction(() => {
    const account = findAccount(db, id);
    if (!account) throw new AccountRefused('not-found');
    if (account.disabledAt === null) return false;
    setDisabledAt(db, id, null);
    return true;
  })();
}

/**
 * The enabled account an open link is for, and the link; null for anything else (an unknown,
 * used, expired or replaced link, or a disabled account), so every bad link reads the same.
 */
export function openLinkFor(
  db: Database,
  token: string,
  now: Date,
): { account: AccountRow; link: UserLinkRow } | null {
  const link = findOpenUserLink(db, hashLinkToken(token), now);
  if (!link) return null;
  const account = findAccount(db, link.userId);
  if (!account || account.disabledAt !== null) return null;
  return { account, link };
}

/**
 * Uses a password link: in one transaction it is marked used (only one request can), the password is set,
 * the account gets a `local` identity if it had none, its other links go, a reset ends every
 * session the account had, and a link issued with `revokeTokens` revokes its API tokens
 * (`tokensRevoked`: how many). Null when the link could not be used (as `openLinkFor`).
 */
export function useUserLink(
  db: Database,
  input: { token: string; passwordHash: string; now: Date },
): {
  account: AccountRow;
  kind: UserLinkKind;
  revokeTokens: boolean;
  tokensRevoked: number;
} | null {
  return db.transaction(() => {
    const found = openLinkFor(db, input.token, input.now);
    // A single sign-on link never sets a password: the admin chose an account without one.
    if (found?.link.method !== 'password') return null;
    if (!consumeUserLink(db, hashLinkToken(input.token), input.now)) return null;
    const { account, link } = found;
    const id = account.user.id;
    updatePasswordHash(db, id, input.passwordHash);
    if (!account.providers.includes('local')) addIdentity(db, id, 'local', id, input.now);
    deleteUserLinks(db, id);
    if (link.kind === 'reset') deleteSessionsForUser(db, id);
    const tokensRevoked = link.revokeTokens ? revokeTokensOfUser(db, id, input.now) : 0;
    setLastSignIn(db, id, input.now);
    return { account, kind: link.kind, revokeTokens: link.revokeTokens, tokensRevoked };
  })();
}

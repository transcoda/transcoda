import type { User } from '@transcoda/contract';
import type { RoleId } from '@transcoda/shared';
import type { Database } from '../../db/open.ts';
import { deleteSessionsByMethod, deleteSessionsForUser } from '../../db/repos/sessions.ts';
import { revokeTokensOfUser } from '../../db/repos/tokens.ts';
import { consumeUserLink, deleteUserLinks, type UserLinkKind } from '../../db/repos/user-links.ts';
import {
  addIdentity,
  createSsoUser,
  findAccount,
  findUserIdByOidcIdentity,
  removeOidcIdentity,
  setRoleSource,
  usernameTaken,
} from '../../db/repos/users.ts';
import type { RoleMap } from '../../platform/oidc-config.ts';
import {
  AccountRefused,
  changeRole,
  hashLinkToken,
  keepAnAdmin,
  openLinkFor,
  refuseSelf,
} from '../accounts.ts';
import { deriveUsername, roleFromGroups, type SignInClaims } from './claims.ts';
import type { OidcIdentity } from './provider.ts';

/**
 * Accounts and single sign-on (docs/users.md, "Single sign-on"): finding the account an identity
 * signs in as, linking, invites taken up with single sign-on, accounts made at first sign-in and
 * roles from the provider's groups. An account is only ever found by `(issuer, subject)`, never by
 * email or user name, and the provider never enables a disabled account.
 */

/**
 * The account an SSO identity signs in as: the one linked to exactly this `(issuer, subject)`.
 * Never by email or user name. A disabled account is refused; the provider can't enable it.
 */
export function resolveSignIn(
  db: Database,
  identity: OidcIdentity,
): { user: User } | { code: 'no_account' | 'disabled'; user: User | null } {
  const id = findUserIdByOidcIdentity(db, identity.issuer, identity.subject);
  const account = id === null ? null : findAccount(db, id);
  if (account === null) return { code: 'no_account', user: null };
  if (account.disabledAt !== null) return { code: 'disabled', user: account.user };
  return { user: account.user };
}

/**
 * Links `identity` to the account `userId`, replacing the account's earlier SSO link (one per
 * account; a changed issuer needs a new link). Refused with `taken` when the identity belongs to
 * another account.
 */
export function linkIdentity(
  db: Database,
  userId: string,
  identity: OidcIdentity,
  now: Date,
): 'linked' | 'taken' {
  try {
    return db.transaction(() => {
      const owner = findUserIdByOidcIdentity(db, identity.issuer, identity.subject);
      if (owner === userId) return 'linked' as const;
      if (owner !== null) return 'taken' as const;
      removeOidcIdentity(db, userId);
      addIdentity(db, userId, 'oidc', identity.subject, now, identity.issuer);
      return 'linked' as const;
    })();
  } catch (err) {
    // The same subject stored under an earlier issuer, by another account.
    if (String((err as { code?: unknown }).code).startsWith('SQLITE_CONSTRAINT')) return 'taken';
    throw err;
  }
}

/** What a sign-in did to the account's role. */
export type RoleSync =
  /** The role is set by hand (or no role map is configured): left alone. */
  | { kind: 'manual' }
  | { kind: 'same'; role: RoleId }
  | { kind: 'changed'; from: RoleId; to: RoleId }
  /** The groups would demote the last active admin: the account stays admin. */
  | { kind: 'kept_admin'; wanted: RoleId }
  /** No group gives a role: the sign-in is refused and nothing changes. */
  | { kind: 'no_role' };

/**
 * Sets the role of an account whose role comes from the provider (`role_source = 'idp'`) from its
 * groups at sign-in: the most powerful matching role. A lower role narrows the account's API
 * tokens from their next request, as a change on the Users page does. The last active admin is
 * never demoted. Nothing happens for a manual role or without a role map.
 */
export function syncRole(
  db: Database,
  userId: string,
  groups: readonly string[] | null,
  roleMap: RoleMap | null,
): RoleSync {
  const account = findAccount(db, userId);
  if (account === null || roleMap === null || account.roleSource !== 'idp') {
    return { kind: 'manual' };
  }
  const role = roleFromGroups(roleMap, groups ?? []);
  if (role === null) return { kind: 'no_role' };
  const from = account.user.role;
  if (role === from) return { kind: 'same', role };
  try {
    changeRole(db, { actorId: null, id: userId, role });
  } catch (err) {
    if (err instanceof AccountRefused && err.reason === 'last-admin') {
      return { kind: 'kept_admin', wanted: role };
    }
    throw err;
  }
  return { kind: 'changed', from, to: role };
}

/** Thrown inside a transaction to undo it; carries why. */
class Undo extends Error {
  constructor(readonly code: 'taken' | 'no_role') {
    super(code);
  }
}

export type SsoLinkUse =
  | {
      ok: true;
      user: User;
      kind: UserLinkKind;
      revokeTokens: boolean;
      tokensRevoked: number;
      sync: RoleSync;
    }
  | { ok: false; code: 'link_invalid' | 'taken' | 'no_role' };

/**
 * Takes up a single sign-on link (`method = 'sso'`): in one transaction it is marked used, the
 * identity is bound to the link's account (replacing an earlier SSO link; refused when another
 * account has the identity), the account's other links go, a reset link ends its sessions, a link
 * issued with `revokeTokens` revokes its API tokens, and a role from groups is set. Any refusal
 * undoes all of it, so the link can be used again.
 */
export function useSsoLink(
  db: Database,
  input: {
    token: string;
    identity: OidcIdentity;
    groups: readonly string[] | null;
    roleMap: RoleMap | null;
    now: Date;
  },
): SsoLinkUse {
  try {
    return db.transaction((): SsoLinkUse => {
      const found = openLinkFor(db, input.token, input.now);
      if (found?.link.method !== 'sso') return { ok: false, code: 'link_invalid' };
      if (!consumeUserLink(db, hashLinkToken(input.token), input.now)) {
        return { ok: false, code: 'link_invalid' };
      }
      const { account, link } = found;
      const id = account.user.id;
      if (linkIdentity(db, id, input.identity, input.now) === 'taken') throw new Undo('taken');
      deleteUserLinks(db, id);
      if (link.kind === 'reset') deleteSessionsForUser(db, id);
      const tokensRevoked = link.revokeTokens ? revokeTokensOfUser(db, id, input.now) : 0;
      const sync = syncRole(db, id, input.groups, input.roleMap);
      if (sync.kind === 'no_role') throw new Undo('no_role');
      const user = findAccount(db, id)?.user ?? account.user;
      return {
        ok: true,
        user,
        kind: link.kind,
        revokeTokens: link.revokeTokens,
        tokensRevoked,
        sync,
      };
    })();
  } catch (err) {
    if (err instanceof Undo) return { ok: false, code: err.code };
    throw err;
  }
}

/**
 * An account for a person signing in for the first time (`TRANSCODA_OIDC_AUTO_CREATE`), with the
 * role their groups give; `no_role` when none does. Its name comes from the claims (`deriveUsername`)
 * and is only a name: later sign-ins find it by the identity.
 */
export function createAtFirstSignIn(
  db: Database,
  input: { identity: OidcIdentity; claims: SignInClaims; roleMap: RoleMap; now: Date },
): { ok: true; user: User } | { ok: false; code: 'no_role' } {
  const role = roleFromGroups(input.roleMap, input.claims.groups ?? []);
  if (role === null) return { ok: false, code: 'no_role' };
  const user = db.transaction(() => {
    const username = deriveUsername(input.claims, input.identity.subject, (n) =>
      usernameTaken(db, n),
    );
    return createSsoUser(
      db,
      {
        username,
        role,
        issuer: input.identity.issuer,
        subject: input.identity.subject,
      },
      input.now,
    );
  })();
  return { ok: true, user };
}

/**
 * An admin removes another account's single sign-on link: its single sign-on sessions end, and a
 * role from the provider becomes manual (nothing is left to set it). Refused when it would leave
 * no admin who can sign in. False when the account had no link.
 */
export function unlinkSsoOf(db: Database, input: { actorId: string; id: string }): boolean {
  refuseSelf(input.actorId, input.id);
  return db.transaction(() => {
    const account = findAccount(db, input.id);
    if (!account) throw new AccountRefused('not-found');
    if (!removeOidcIdentity(db, input.id)) return false;
    keepAnAdmin(db);
    deleteSessionsByMethod(db, input.id, 'oidc');
    setRoleSource(db, input.id, 'manual');
    return true;
  })();
}

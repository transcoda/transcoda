import type { ManagedUser } from '@transcoda/contract';
import {
  AccountRefused,
  changeRole,
  disableAccount,
  enableAccount,
  issueUserLink,
  listManagedUsers,
  managedUser,
} from '../../auth/accounts.ts';
import { unlinkSsoOf } from '../../auth/oidc/accounts.ts';
import {
  createInvitedUser,
  findAccount,
  setRoleSource as storeRoleSource,
} from '../../db/repos/users.ts';
import { recordAudit } from '../audit.ts';
import type { ServerContext } from '../context.ts';
import { os, requireHumanPermission } from '../middleware.ts';

/**
 * Accounts: an admin's browser session only. Every API token is refused whatever its scopes, and
 * there is no MCP tool: who may sign in is a person's decision (docs/dev/server-api.md, "Auth").
 */
const requireUsersAdmin = requireHumanPermission('users:manage', 'Users are managed in the UI');

const SELF_REFUSAL =
  "You can't change your own role or disable your own account. Another admin can.";

const target = (u: { id: string; username: string }) => ({
  kind: 'user',
  id: u.id,
  name: u.username,
});

function isUniqueViolation(e: unknown): boolean {
  return (e as { code?: string } | null)?.code === 'SQLITE_CONSTRAINT_UNIQUE';
}

/** The account after a change, as the page lists it. */
function reread(context: ServerContext, id: string): ManagedUser {
  const user = managedUser(context.deps.db, id, context.deps.now());
  if (!user) throw new Error(`account ${id} vanished`);
  return user;
}

export const list = os.users.list
  .use(requireUsersAdmin)
  .handler(({ context }) => listManagedUsers(context.deps.db, context.deps.now()));

export const sso = os.users.sso.use(requireUsersAdmin).handler(({ context }) => {
  const { oidc } = context.deps;
  return {
    provider: oidc === null ? null : oidc.name,
    rolesFromGroups: oidc?.rolesFromGroups ?? false,
    autoCreate: oidc?.autoCreate ?? false,
  };
});

export const invite = os.users.invite
  .use(requireUsersAdmin)
  .handler(({ input, context, errors }) => {
    const { db } = context.deps;
    const now = context.deps.now();
    const method = input.method ?? 'password';
    if (method === 'sso' && context.deps.oidc === null) throw errors.SSO_UNAVAILABLE();
    const issued = (() => {
      try {
        return db.transaction(() => {
          const user = createInvitedUser(db, { username: input.username, role: input.role }, now);
          const account = findAccount(db, user.id);
          if (!account) throw new Error('invited account not found');
          return {
            user,
            link: issueUserLink(db, account, context.auth.user.id, now, { method }),
          };
        })();
      } catch (e) {
        if (isUniqueViolation(e)) throw errors.USERNAME_TAKEN();
        throw e;
      }
    })();
    recordAudit(context, 'user.invited', {
      target: target(issued.user),
      details: { role: issued.user.role, ...(method === 'sso' ? { method } : {}) },
    });
    return { user: reread(context, issued.user.id), link: issued.link };
  });

export const issueLink = os.users.issueLink
  .use(requireUsersAdmin)
  .handler(({ input, context, errors }) => {
    const { db } = context.deps;
    const account = findAccount(db, input.id);
    if (!account) throw errors.NOT_FOUND();
    if (account.disabledAt !== null) throw errors.USER_DISABLED();
    const method = input.method ?? 'password';
    if (method === 'sso' && context.deps.oidc === null) throw errors.SSO_UNAVAILABLE();
    const link = issueUserLink(db, account, context.auth.user.id, context.deps.now(), {
      revokeTokens: input.revokeTokens ?? false,
      method,
    });
    recordAudit(context, 'user.link_issued', {
      target: target(account.user),
      details: {
        kind: link.kind,
        ...(method === 'sso' ? { method } : {}),
        revokeTokens: link.revokeTokens,
      },
    });
    return { user: reread(context, account.user.id), link };
  });

/** Maps a refused account change to the procedure's error. */
function refusal(
  e: unknown,
  errors: { NOT_FOUND(): Error; LAST_ADMIN(): Error; FORBIDDEN(o: { message: string }): Error },
): Error {
  if (!(e instanceof AccountRefused)) return e instanceof Error ? e : new Error(String(e));
  if (e.reason === 'not-found') return errors.NOT_FOUND();
  if (e.reason === 'last-admin') return errors.LAST_ADMIN();
  return errors.FORBIDDEN({ message: SELF_REFUSAL });
}

export const setRole = os.users.setRole
  .use(requireUsersAdmin)
  .handler(({ input, context, errors }) => {
    let from: string;
    try {
      from = changeRole(context.deps.db, {
        actorId: context.auth.user.id,
        id: input.id,
        role: input.role,
        // A role chosen here is set by hand from now on, even if it came from the provider.
        source: 'manual',
      });
    } catch (e) {
      throw refusal(e, errors);
    }
    const user = reread(context, input.id);
    if (from !== input.role) {
      recordAudit(context, 'user.role_changed', {
        target: target(user),
        details: { from, to: input.role },
      });
    }
    return user;
  });

/**
 * Where the account's role comes from. `idp` needs a role map; the role then changes at the
 * account's next single sign-on. `manual` keeps the role it has.
 */
export const setRoleSource = os.users.setRoleSource
  .use(requireUsersAdmin)
  .handler(({ input, context, errors }) => {
    const { db, oidc } = context.deps;
    if (input.id === context.auth.user.id) throw errors.FORBIDDEN({ message: SELF_REFUSAL });
    const account = findAccount(db, input.id);
    if (!account) throw errors.NOT_FOUND();
    if (input.source === 'idp' && !oidc?.rolesFromGroups) {
      throw errors.SSO_UNAVAILABLE({
        message: 'Roles from groups need TRANSCODA_OIDC_ROLE_MAP on the server.',
      });
    }
    if (account.roleSource !== input.source) {
      storeRoleSource(db, input.id, input.source);
      recordAudit(context, 'user.role_source_changed', {
        target: target(account.user),
        details: { from: account.roleSource, to: input.source },
      });
    }
    return reread(context, input.id);
  });

/** Removes another account's single sign-on link; its single sign-on sessions end. */
export const unlinkSso = os.users.unlinkSso
  .use(requireUsersAdmin)
  .handler(({ input, context, errors }) => {
    let removed: boolean;
    try {
      removed = unlinkSsoOf(context.deps.db, { actorId: context.auth.user.id, id: input.id });
    } catch (e) {
      throw refusal(e, errors);
    }
    if (!removed) throw errors.NOT_FOUND({ message: 'No single sign-on link' });
    const user = reread(context, input.id);
    recordAudit(context, 'user.identity_unlinked', {
      target: target(user),
      details: { provider: 'oidc' },
    });
    return user;
  });

export const disable = os.users.disable
  .use(requireUsersAdmin)
  .handler(({ input, context, errors }) => {
    let changed: boolean;
    try {
      changed = disableAccount(context.deps.db, {
        actorId: context.auth.user.id,
        id: input.id,
        now: context.deps.now(),
      });
    } catch (e) {
      throw refusal(e, errors);
    }
    const user = reread(context, input.id);
    if (changed) recordAudit(context, 'user.disabled', { target: target(user) });
    return user;
  });

export const enable = os.users.enable
  .use(requireUsersAdmin)
  .handler(({ input, context, errors }) => {
    let changed: boolean;
    try {
      changed = enableAccount(context.deps.db, input.id);
    } catch (e) {
      if (e instanceof AccountRefused) throw errors.NOT_FOUND();
      throw e;
    }
    const user = reread(context, input.id);
    if (changed) recordAudit(context, 'user.enabled', { target: target(user) });
    return user;
  });

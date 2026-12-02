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
import { createInvitedUser, findAccount } from '../../db/repos/users.ts';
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

export const invite = os.users.invite
  .use(requireUsersAdmin)
  .handler(({ input, context, errors }) => {
    const { db } = context.deps;
    const now = context.deps.now();
    const issued = (() => {
      try {
        return db.transaction(() => {
          const user = createInvitedUser(db, { username: input.username, role: input.role }, now);
          const account = findAccount(db, user.id);
          if (!account) throw new Error('invited account not found');
          return { user, link: issueUserLink(db, account, context.auth.user.id, now) };
        })();
      } catch (e) {
        if (isUniqueViolation(e)) throw errors.USERNAME_TAKEN();
        throw e;
      }
    })();
    recordAudit(context, 'user.invited', {
      target: target(issued.user),
      details: { role: issued.user.role },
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
    const link = issueUserLink(db, account, context.auth.user.id, context.deps.now(), {
      revokeTokens: input.revokeTokens ?? false,
    });
    recordAudit(context, 'user.link_issued', {
      target: target(account.user),
      details: { kind: link.kind, revokeTokens: link.revokeTokens },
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

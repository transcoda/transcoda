import { oc } from '@orpc/contract';
import { z } from 'zod';
import { authedErrors, mutationErrors, pickErrors } from '../errors.ts';
import {
  ManagedUserSchema,
  UserIdInputSchema,
  UserInviteInputSchema,
  UserIssueLinkInputSchema,
  UserLinkIssuedSchema,
  UserSetRoleInputSchema,
} from '../schemas/users.ts';

/**
 * Accounts, for an admin's browser session only (`users:manage`; every API token is refused).
 * Nothing here deletes an account: disabling keeps its name on past records.
 */
export const users = {
  list: oc
    .route({ method: 'GET', path: '/users', tags: ['users'], summary: 'List accounts' })
    .errors(authedErrors)
    .output(z.array(ManagedUserSchema)),
  /** A new account with a role and no password yet, and its one-time invite link. */
  invite: oc
    .route({ method: 'POST', path: '/users', tags: ['users'], summary: 'Invite a user' })
    .errors({ ...mutationErrors, ...pickErrors('USERNAME_TAKEN') })
    .input(UserInviteInputSchema)
    .output(UserLinkIssuedSchema),
  /**
   * A fresh link for an account: a new invite while it has no password, else a password reset.
   * Any link issued before for the account stops working.
   */
  issueLink: oc
    .route({
      method: 'POST',
      path: '/users/{id}/link',
      tags: ['users'],
      summary: 'Issue a new invite or password-reset link',
    })
    .errors({ ...mutationErrors, ...pickErrors('NOT_FOUND', 'USER_DISABLED') })
    .input(UserIssueLinkInputSchema)
    .output(UserLinkIssuedSchema),
  setRole: oc
    .route({
      method: 'PUT',
      path: '/users/{id}/role',
      tags: ['users'],
      summary: "Change an account's role",
    })
    .errors({ ...mutationErrors, ...pickErrors('NOT_FOUND', 'LAST_ADMIN') })
    .input(UserSetRoleInputSchema)
    .output(ManagedUserSchema),
  /** Signs the account out everywhere and stops its API tokens and open link. */
  disable: oc
    .route({
      method: 'POST',
      path: '/users/{id}/disable',
      tags: ['users'],
      summary: 'Disable an account',
    })
    .errors({ ...mutationErrors, ...pickErrors('NOT_FOUND', 'LAST_ADMIN') })
    .input(UserIdInputSchema)
    .output(ManagedUserSchema),
  enable: oc
    .route({
      method: 'POST',
      path: '/users/{id}/enable',
      tags: ['users'],
      summary: 'Enable a disabled account',
    })
    .errors({ ...mutationErrors, ...pickErrors('NOT_FOUND') })
    .input(UserIdInputSchema)
    .output(ManagedUserSchema),
};

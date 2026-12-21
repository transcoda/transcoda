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
  UserSetRoleSourceInputSchema,
  UsersSsoOutputSchema,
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
  /** Single sign-on as the Users page needs it: the provider, roles from groups, accounts at first sign-in. */
  sso: oc
    .route({
      method: 'GET',
      path: '/users/sso',
      tags: ['users'],
      summary: 'Single sign-on for accounts',
    })
    .errors(authedErrors)
    .output(UsersSsoOutputSchema),
  /**
   * A new account with a role and no sign-in method yet, and its one-time invite link: to choose a
   * password, or (`method: 'sso'`) to sign in with single sign-on.
   */
  invite: oc
    .route({ method: 'POST', path: '/users', tags: ['users'], summary: 'Invite a user' })
    .errors({ ...mutationErrors, ...pickErrors('USERNAME_TAKEN', 'SSO_UNAVAILABLE') })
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
    .errors({ ...mutationErrors, ...pickErrors('NOT_FOUND', 'USER_DISABLED', 'SSO_UNAVAILABLE') })
    .input(UserIssueLinkInputSchema)
    .output(UserLinkIssuedSchema),
  /** Sets the role here; an account whose role came from the provider's groups becomes manual. */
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
  /** Where the account's role comes from: this page, or the provider's groups at each sign-in. */
  setRoleSource: oc
    .route({
      method: 'PUT',
      path: '/users/{id}/role-source',
      tags: ['users'],
      summary: "Set where an account's role comes from",
    })
    .errors({ ...mutationErrors, ...pickErrors('NOT_FOUND', 'SSO_UNAVAILABLE') })
    .input(UserSetRoleSourceInputSchema)
    .output(ManagedUserSchema),
  /**
   * Removes the account's single sign-on link and ends its single sign-on sessions. Its role, if it
   * came from the provider, stays as it is and becomes manual.
   */
  unlinkSso: oc
    .route({
      method: 'POST',
      path: '/users/{id}/sso/unlink',
      tags: ['users'],
      summary: "Remove an account's single sign-on link",
    })
    .errors({ ...mutationErrors, ...pickErrors('NOT_FOUND', 'LAST_ADMIN') })
    .input(UserIdInputSchema)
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

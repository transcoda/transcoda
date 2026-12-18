import { oc } from '@orpc/contract';
import { mutationErrors, pickErrors } from '../errors.ts';
import { publicSpec } from '../openapi.ts';
import {
  AuthUserOutputSchema,
  ChangePasswordInputSchema,
  CredentialsSchema,
  MeOutputSchema,
  OkOutputSchema,
  UserLinkCheckInputSchema,
  UserLinkCheckOutputSchema,
  UserLinkUseInputSchema,
} from '../schemas/auth.ts';

export const auth = {
  setup: oc
    .route({
      method: 'POST',
      path: '/auth/setup',
      tags: ['auth'],
      summary: 'Create the first user',
      spec: publicSpec,
    })
    .errors(pickErrors('SETUP_ALREADY_DONE', 'CSRF_FAILED'))
    .input(CredentialsSchema)
    .output(AuthUserOutputSchema),
  login: oc
    .route({
      method: 'POST',
      path: '/auth/login',
      tags: ['auth'],
      summary: 'Log in',
      spec: publicSpec,
    })
    .errors(pickErrors('INVALID_CREDENTIALS', 'RATE_LIMITED', 'CSRF_FAILED'))
    .input(CredentialsSchema)
    .output(AuthUserOutputSchema),
  logout: oc
    .route({ method: 'POST', path: '/auth/logout', tags: ['auth'], summary: 'Log out' })
    .errors(mutationErrors)
    .output(OkOutputSchema),
  me: oc
    .route({
      method: 'GET',
      path: '/auth/me',
      tags: ['auth'],
      summary: 'Current session and setup state',
      spec: publicSpec,
    })
    .output(MeOutputSchema),
  /** A person's browser session only; signs out the user's other sessions (API tokens keep working). */
  changePassword: oc
    .route({ method: 'POST', path: '/auth/password', tags: ['auth'], summary: 'Change password' })
    .errors({ ...mutationErrors, ...pickErrors('INVALID_CREDENTIALS', 'RATE_LIMITED') })
    .input(ChangePasswordInputSchema)
    .output(OkOutputSchema),
  /**
   * The account an invite or password-reset link is for, before its password is chosen. Public:
   * the link's secret is the credential. Same-origin and rate-limited like login.
   */
  linkInfo: oc
    .route({
      method: 'POST',
      path: '/auth/link/check',
      tags: ['auth'],
      summary: 'Check an invite or password-reset link',
      spec: publicSpec,
    })
    .errors(pickErrors('LINK_INVALID', 'RATE_LIMITED', 'CSRF_FAILED'))
    .input(UserLinkCheckInputSchema)
    .output(UserLinkCheckOutputSchema),
  /**
   * Sets the account's password from a one-time link and signs it in. A reset link also signs the
   * account out of every other session. The link can't be used again.
   */
  acceptLink: oc
    .route({
      method: 'POST',
      path: '/auth/link',
      tags: ['auth'],
      summary: 'Set a password from an invite or password-reset link',
      spec: publicSpec,
    })
    .errors(pickErrors('LINK_INVALID', 'RATE_LIMITED', 'CSRF_FAILED'))
    .input(UserLinkUseInputSchema)
    .output(AuthUserOutputSchema),
};

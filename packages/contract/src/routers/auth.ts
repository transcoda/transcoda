import { oc } from '@orpc/contract';
import { authedErrors, mutationErrors, pickErrors } from '../errors.ts';
import { publicSpec } from '../openapi.ts';
import {
  AuthUserOutputSchema,
  ChangePasswordInputSchema,
  CredentialsSchema,
  LogoutOutputSchema,
  MeOutputSchema,
  OkOutputSchema,
  SsoInviteOutputSchema,
  SsoLinkOutputSchema,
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
  /**
   * Ends the caller's session. A single sign-on session with `TRANSCODA_OIDC_LOGOUT=idp` also
   * answers the provider's end-session URL to send the browser to.
   */
  logout: oc
    .route({ method: 'POST', path: '/auth/logout', tags: ['auth'], summary: 'Log out' })
    .errors(mutationErrors)
    .output(LogoutOutputSchema),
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
  /**
   * Starts taking up an `sso` invite link: keeps the link's secret in the server's pending sign-in,
   * sets the sign-in's binding cookie and answers the provider URL to go to. The link is used up at
   * the callback, which binds the identity to the invited account and signs it in. Same-origin and
   * rate-limited like the other link procedures.
   */
  ssoInvite: oc
    .route({
      method: 'POST',
      path: '/auth/link/sso',
      tags: ['auth'],
      summary: 'Take up an invite link with single sign-on',
      spec: publicSpec,
    })
    .errors(pickErrors('LINK_INVALID', 'RATE_LIMITED', 'CSRF_FAILED', 'SSO_UNAVAILABLE'))
    .input(UserLinkCheckInputSchema)
    .output(SsoInviteOutputSchema),
  /** The signed-in person's own single sign-on link, for Settings → Account. */
  ssoLink: oc
    .route({
      method: 'GET',
      path: '/auth/sso',
      tags: ['auth'],
      summary: 'Your single sign-on link',
    })
    .errors(authedErrors)
    .output(SsoLinkOutputSchema),
  /**
   * Removes the signed-in person's own single sign-on link. A person's browser session only, and
   * only while the account has a password, so it keeps a way to sign in. Ends the account's other
   * single sign-on sessions.
   */
  unlinkSso: oc
    .route({
      method: 'POST',
      path: '/auth/sso/unlink',
      tags: ['auth'],
      summary: 'Remove your single sign-on link',
    })
    .errors({ ...mutationErrors, ...pickErrors('NOT_FOUND', 'SSO_LAST_SIGN_IN') })
    .output(OkOutputSchema),
};

import type { SsoErrorCode } from '@transcoda/shared';

/**
 * Why a single sign-on did not work, from `?sso=<code>` (`SSO_ERROR_CODES`). Fixed words: the
 * provider's own text is never shown (the server logs it).
 */
export function ssoErrorText(code: SsoErrorCode, provider: string): string {
  switch (code) {
    case 'expired':
      return 'That sign-in took too long or was started in another browser. Try again.';
    case 'denied':
      return `The sign-in was cancelled at ${provider}.`;
    case 'no_account':
      return `No account here is linked to your ${provider} identity. Sign in with your password and link it under Settings → Account, or ask an admin.`;
    case 'no_role':
      return `None of your ${provider} groups gives a role on this server. Ask an admin.`;
    case 'link_invalid':
      return 'That invite link is no longer valid. Ask an admin for a new one.';
    case 'disabled':
      return 'This account is disabled. Ask an admin to enable it.';
    case 'provider':
      return `Couldn't sign in with ${provider}. Try again, or sign in with your password.`;
    case 'rate_limited':
      return 'Too many sign-in attempts. Try again in a minute.';
    case 'taken':
      return `That ${provider} identity is linked to another account.`;
  }
}

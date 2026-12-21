/**
 * One-time links: an invite, or a password reset for an account that has a password. How long a
 * new link stays valid is a setting (`users.linkDays`); these are its default and bounds.
 */
export const USER_LINK_DAYS_DEFAULT = 7;
/** The bounds of "Links stay valid for", in days. */
export const USER_LINK_DAYS_MIN = 1;
export const USER_LINK_DAYS_MAX = 30;

/**
 * The web path a link opens: the token goes in the fragment, which browsers never send to a
 * server, so it stays out of access logs, proxies and `Referer` headers.
 */
export function userLinkPath(token: string): string {
  return `/invite#${token}`;
}

/** Single sign-on starts here (a browser navigation), and the provider sends people back to the callback. */
export const SSO_START_PATH = '/api/auth/oidc/start';
export const SSO_CALLBACK_PATH = '/api/auth/oidc/callback';

/** Why a single sign-on did not work, as `?sso=<code>` on the page it returns to. */
export const SSO_ERROR_CODES = [
  /** The sign-in took too long, was used already, or was started in another browser. */
  'expired',
  /** Refused at the provider (the person cancelled, or the provider said no). */
  'denied',
  /** No account here is linked to this identity (and none is made at first sign-in). */
  'no_account',
  /** Roles come from the provider's groups, and none of this person's groups gives one. */
  'no_role',
  /** Signing in from an invite link that is unknown, used, expired or replaced. */
  'link_invalid',
  /** The account is disabled. */
  'disabled',
  /** The provider could not be reached or answered something Transcoda does not accept. */
  'provider',
  /** Too many sign-ins from this address. */
  'rate_limited',
  /** Linking: the identity is already linked to another account. */
  'taken',
] as const;
export type SsoErrorCode = (typeof SSO_ERROR_CODES)[number];

export function isSsoErrorCode(value: unknown): value is SsoErrorCode {
  return typeof value === 'string' && (SSO_ERROR_CODES as readonly string[]).includes(value);
}

/**
 * Signing in from the sign-in page, linking the signed-in person's own account (Settings →
 * Account), or taking up an invite link that binds the identity to the invited account.
 */
export type SsoIntent = 'signin' | 'link' | 'invite';

/**
 * How an invite or reset link is taken up: `password` sets a password; `sso` binds the person's
 * single sign-on identity to the account and sets no password.
 */
export const USER_LINK_METHODS = ['password', 'sso'] as const;
export type UserLinkMethod = (typeof USER_LINK_METHODS)[number];

/** The path that starts a single sign-on from a page (an invite starts through `auth.ssoInvite`). */
export function ssoStartPath(intent: Exclude<SsoIntent, 'invite'>): string {
  return `${SSO_START_PATH}?intent=${intent}`;
}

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

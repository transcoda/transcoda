export const SESSION_COOKIE = 'tcd_session';

export function sessionCookie(id: string, opts: { secure: boolean; expires: Date }): string {
  const parts = [
    `${SESSION_COOKIE}=${id}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Expires=${opts.expires.toUTCString()}`,
  ];
  if (opts.secure) parts.push('Secure');
  return parts.join('; ');
}

export function clearSessionCookie(opts: { secure: boolean }): string {
  const parts = [
    `${SESSION_COOKIE}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ];
  if (opts.secure) parts.push('Secure');
  return parts.join('; ');
}

export function readCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    return part.slice(eq + 1).trim();
  }
  return null;
}

/**
 * Binds a single sign-on to the browser that started it: a random value, its hash kept with the
 * sign-in's state. Sent only to the sign-in routes, and gone after 10 minutes. `SameSite=Lax`, so
 * the provider's redirect back (a top-level GET) carries it.
 */
export const OIDC_COOKIE = 'tcd_oidc';
const OIDC_COOKIE_PATH = '/api/auth/oidc';

export function oidcCookie(
  value: string,
  opts: { secure: boolean; maxAgeSeconds: number },
): string {
  const parts = [
    `${OIDC_COOKIE}=${value}`,
    `Path=${OIDC_COOKIE_PATH}`,
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${opts.maxAgeSeconds}`,
  ];
  if (opts.secure) parts.push('Secure');
  return parts.join('; ');
}

export function clearOidcCookie(opts: { secure: boolean }): string {
  return oidcCookie('', { ...opts, maxAgeSeconds: 0 });
}

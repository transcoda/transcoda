import { hasControlChar } from '../../platform/oidc-config.ts';

const PLACEHOLDER = 'http://transcoda.invalid';
const MAX_LENGTH = 512;

/**
 * Where a single sign-on returns to: a path on this server, else `fallback`. It must start with one
 * `/` (not `//` or `/\`, which browsers read as another host), hold no scheme, control character
 * or backslash, and stay on this origin once resolved. The provider never chooses it: it is fixed
 * in the server-side state when the sign-in starts.
 */
export function safeReturnTo(raw: string | null | undefined, fallback: string): string {
  if (typeof raw !== 'string' || raw === '' || raw.length > MAX_LENGTH) return fallback;
  if (!raw.startsWith('/') || raw.startsWith('//')) return fallback;
  if (raw.includes('\\') || hasControlChar(raw)) return fallback;
  let url: URL;
  try {
    url = new URL(raw, PLACEHOLDER);
  } catch {
    return fallback;
  }
  if (url.origin !== PLACEHOLDER) return fallback;
  // Never back into the sign-in itself.
  if (url.pathname.startsWith('/api/')) return fallback;
  return `${url.pathname}${url.search}${url.hash}`;
}

/** `path` with `?sso=<value>` set (any earlier `sso` replaced). `path` is already safe. */
export function withSsoParam(path: string, value: string): string {
  const url = new URL(path, PLACEHOLDER);
  url.searchParams.set('sso', value);
  return `${url.pathname}${url.search}${url.hash}`;
}

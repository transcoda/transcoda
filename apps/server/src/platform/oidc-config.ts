// Single sign-on through one OpenID Connect provider (#238), from the TRANSCODA_OIDC_* variables.
// config.ts reads the variables and calls `parseOidcConfig`; auth/oidc/ runs the sign-in.
import { isIP } from 'node:net';

/** The provider and how Transcoda signs in there. The secret is never logged or returned. */
export interface OidcConfig {
  /** TRANSCODA_OIDC_ISSUER: the issuer URL; discovery must report exactly this issuer. */
  issuer: string;
  /** TRANSCODA_OIDC_CLIENT_ID. */
  clientId: string;
  /** TRANSCODA_OIDC_CLIENT_SECRET or the file TRANSCODA_OIDC_CLIENT_SECRET_FILE names; null: a public client (PKCE only). */
  clientSecret: string | null;
  /** TRANSCODA_OIDC_NAME: the provider's name on the sign-in button ("Sign in with <name>"). */
  name: string;
  /** TRANSCODA_OIDC_SCOPES: the scopes asked for, `openid` always among them. */
  scopes: string[];
}

/** The raw values, as config.ts reads them. */
export interface OidcEnv {
  issuer: string | undefined;
  clientId: string | undefined;
  clientSecret: string | undefined;
  clientSecretFile: string | undefined;
  name: string | undefined;
  scopes: string | undefined;
}

export const OIDC_DEFAULT_NAME = 'single sign-on';
export const OIDC_DEFAULT_SCOPES = ['openid', 'profile', 'email'];
const NAME_MAX = 60;
const SCOPE = /^[\x21\x23-\x5B\x5D-\x7E]+$/;

const blank = (v: string | undefined): boolean => v === undefined || v.trim() === '';

/** A control character (C0 or DEL): never part of a name or a path. */
export const hasControlChar = (v: string): boolean =>
  [...v].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f);

/**
 * A loopback host: `localhost`, 127.0.0.0/8 or `::1`. Only there may the issuer use `http`; the
 * code and the ID token travel over this connection.
 */
export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (isIP(host) === 4) return host.startsWith('127.');
  return host === '::1';
}

function parseIssuer(value: string): string {
  const bad = (why: string) => new Error(`TRANSCODA_OIDC_ISSUER ${why}`);
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw bad('is not a URL');
  }
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
    throw bad('must have no user name, password, query or fragment');
  }
  if (url.protocol === 'http:') {
    if (!isLoopbackHost(url.hostname)) {
      throw bad(
        'must use https (http only for a provider on this machine: localhost or 127.0.0.1)',
      );
    }
  } else if (url.protocol !== 'https:') {
    throw bad('must be an https URL');
  }
  // As given: discovery compares the provider's `issuer` with it, and a trailing slash counts.
  return value.trim();
}

function parseName(value: string | undefined): string {
  if (blank(value)) return OIDC_DEFAULT_NAME;
  const name = (value as string).trim();
  if (name.length > NAME_MAX || hasControlChar(name)) {
    throw new Error(`TRANSCODA_OIDC_NAME must be 1 to ${NAME_MAX} characters on one line`);
  }
  return name;
}

function parseScopes(value: string | undefined): string[] {
  if (blank(value)) return [...OIDC_DEFAULT_SCOPES];
  const scopes = [
    ...new Set(
      (value as string)
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter((s) => s !== ''),
    ),
  ];
  if (scopes.some((s) => !SCOPE.test(s))) {
    throw new Error('TRANSCODA_OIDC_SCOPES must be scope names separated by spaces');
  }
  if (!scopes.includes('openid')) {
    throw new Error('TRANSCODA_OIDC_SCOPES must include openid');
  }
  return scopes;
}

function parseSecret(env: OidcEnv, readFile: (path: string) => string): string | null {
  const inline = !blank(env.clientSecret);
  const file = !blank(env.clientSecretFile);
  if (inline && file) {
    throw new Error(
      'set TRANSCODA_OIDC_CLIENT_SECRET or TRANSCODA_OIDC_CLIENT_SECRET_FILE, not both',
    );
  }
  if (inline) return (env.clientSecret as string).trim();
  if (!file) return null;
  const path = (env.clientSecretFile as string).trim();
  if (!path.startsWith('/')) {
    throw new Error('TRANSCODA_OIDC_CLIENT_SECRET_FILE must be an absolute path');
  }
  let secret: string;
  try {
    secret = readFile(path).trim();
  } catch {
    throw new Error('TRANSCODA_OIDC_CLIENT_SECRET_FILE could not be read');
  }
  // The message never repeats the value.
  if (secret === '') throw new Error('TRANSCODA_OIDC_CLIENT_SECRET_FILE is empty');
  return secret;
}

/**
 * The provider, or null when TRANSCODA_OIDC_ISSUER is unset (single sign-on is off). Any other
 * TRANSCODA_OIDC_* variable without an issuer is a mistake, and so is an issuer without a client
 * id. Errors never repeat the secret.
 */
export function parseOidcConfig(
  env: OidcEnv,
  readFile: (path: string) => string,
): OidcConfig | null {
  if (blank(env.issuer)) {
    const stray = (
      [
        ['TRANSCODA_OIDC_CLIENT_ID', env.clientId],
        ['TRANSCODA_OIDC_CLIENT_SECRET', env.clientSecret],
        ['TRANSCODA_OIDC_CLIENT_SECRET_FILE', env.clientSecretFile],
        ['TRANSCODA_OIDC_NAME', env.name],
        ['TRANSCODA_OIDC_SCOPES', env.scopes],
      ] as const
    ).find(([, v]) => !blank(v));
    if (stray) throw new Error(`${stray[0]} needs TRANSCODA_OIDC_ISSUER`);
    return null;
  }
  const issuer = parseIssuer(env.issuer as string);
  if (blank(env.clientId)) throw new Error('TRANSCODA_OIDC_ISSUER needs TRANSCODA_OIDC_CLIENT_ID');
  return {
    issuer,
    clientId: (env.clientId as string).trim(),
    clientSecret: parseSecret(env, readFile),
    name: parseName(env.name),
    scopes: parseScopes(env.scopes),
  };
}

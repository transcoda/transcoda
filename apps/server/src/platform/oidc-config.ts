// Single sign-on through one OpenID Connect provider (#238), from the TRANSCODA_OIDC_* variables.
// config.ts reads the variables and calls `parseOidcConfig`; auth/oidc/ runs the sign-in.
import { isIP } from 'node:net';
import { isRoleId, ROLE_IDS, type RoleId } from '@transcoda/shared';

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
  /** TRANSCODA_OIDC_GROUPS_CLAIM: the claim that lists a person's groups (default `groups`). */
  groupsClaim: string;
  /** TRANSCODA_OIDC_ROLE_MAP: the groups that give each role; null: roles are set by hand only. */
  roleMap: RoleMap | null;
  /** TRANSCODA_OIDC_AUTO_CREATE: make an account at a person's first sign-in (needs a role map). */
  autoCreate: boolean;
  /**
   * TRANSCODA_OIDC_LOGOUT: what signing out of a single sign-on session ends. `local` (default):
   * the Transcoda session only. `idp`: the provider's session too, through its
   * `end_session_endpoint`.
   */
  logout: OidcLogout;
  /** TRANSCODA_OIDC_SESSION_DAYS: how long a single sign-on session lasts; fixed, never sliding. */
  sessionDays: number;
}

export type OidcLogout = 'local' | 'idp';

/** The groups that give each role. A role left out is given by no group. */
export type RoleMap = Partial<Record<RoleId, readonly string[]>>;

/** The raw values, as config.ts reads them. */
export interface OidcEnv {
  issuer: string | undefined;
  clientId: string | undefined;
  clientSecret: string | undefined;
  clientSecretFile: string | undefined;
  name: string | undefined;
  scopes: string | undefined;
  groupsClaim: string | undefined;
  roleMap: string | undefined;
  autoCreate: string | undefined;
  logout: string | undefined;
  sessionDays: string | undefined;
}

export const OIDC_DEFAULT_NAME = 'single sign-on';
export const OIDC_DEFAULT_SCOPES = ['openid', 'profile', 'email'];
export const OIDC_DEFAULT_GROUPS_CLAIM = 'groups';
/**
 * A single sign-on session's default lifetime: disabling someone at the provider takes effect
 * within a week, and signing in again is one click (docs/users.md, "Single sign-on").
 */
export const OIDC_DEFAULT_SESSION_DAYS = 7;
/** At most as long as a password session (30 days), which at least slides only while in use. */
export const OIDC_SESSION_DAYS_MAX = 30;
const CLAIM_MAX = 200;
const GROUP_MAX = 256;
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

function parseGroupsClaim(value: string | undefined): string {
  if (blank(value)) return OIDC_DEFAULT_GROUPS_CLAIM;
  const claim = (value as string).trim();
  if (claim.length > CLAIM_MAX || hasControlChar(claim) || /\s/.test(claim)) {
    throw new Error('TRANSCODA_OIDC_GROUPS_CLAIM must be one claim name');
  }
  return claim;
}

/**
 * `TRANSCODA_OIDC_ROLE_MAP`: `role=group,group;role=group`, e.g.
 * `admin=tc-admins;editor=tc-editors;viewer=everyone`. Each role once; a role left out is given by
 * no group. Group names are compared exactly (case included), as the provider sends them.
 */
export function parseRoleMap(value: string): RoleMap {
  const bad = (why: string) => new Error(`TRANSCODA_OIDC_ROLE_MAP ${why}`);
  const map: RoleMap = {};
  const entries = value
    .split(';')
    .map((e) => e.trim())
    .filter((e) => e !== '');
  if (entries.length === 0) throw bad('names no role');
  for (const entry of entries) {
    const eq = entry.indexOf('=');
    if (eq <= 0) throw bad('must be role=group,group entries separated by ;');
    const role = entry.slice(0, eq).trim().toLowerCase();
    if (!isRoleId(role)) throw bad(`names an unknown role (roles: ${ROLE_IDS.join(', ')})`);
    if (map[role] !== undefined) throw bad(`names ${role} twice`);
    const groups = [
      ...new Set(
        entry
          .slice(eq + 1)
          .split(',')
          .map((g) => g.trim())
          .filter((g) => g !== ''),
      ),
    ];
    if (groups.length === 0) throw bad(`gives ${role} no group`);
    if (groups.some((g) => g.length > GROUP_MAX || hasControlChar(g))) {
      throw bad(`has a group name that is too long or not on one line`);
    }
    map[role] = groups;
  }
  return map;
}

function parseAutoCreate(value: string | undefined): boolean {
  if (blank(value)) return false;
  const v = (value as string).trim().toLowerCase();
  if (v === 'true' || v === '1') return true;
  if (v === 'false' || v === '0') return false;
  throw new Error('TRANSCODA_OIDC_AUTO_CREATE must be true or false');
}

function parseLogout(value: string | undefined): OidcLogout {
  if (blank(value)) return 'local';
  const v = (value as string).trim().toLowerCase();
  if (v === 'local' || v === 'idp') return v;
  throw new Error('TRANSCODA_OIDC_LOGOUT must be local or idp');
}

function parseSessionDays(value: string | undefined): number {
  if (blank(value)) return OIDC_DEFAULT_SESSION_DAYS;
  const v = (value as string).trim();
  const days = /^\d{1,3}$/.test(v) ? Number(v) : Number.NaN;
  if (!(days >= 1 && days <= OIDC_SESSION_DAYS_MAX)) {
    throw new Error(
      `TRANSCODA_OIDC_SESSION_DAYS must be a whole number of days from 1 to ${OIDC_SESSION_DAYS_MAX}`,
    );
  }
  return days;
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
        ['TRANSCODA_OIDC_GROUPS_CLAIM', env.groupsClaim],
        ['TRANSCODA_OIDC_ROLE_MAP', env.roleMap],
        ['TRANSCODA_OIDC_AUTO_CREATE', env.autoCreate],
        ['TRANSCODA_OIDC_LOGOUT', env.logout],
        ['TRANSCODA_OIDC_SESSION_DAYS', env.sessionDays],
      ] as const
    ).find(([, v]) => !blank(v));
    if (stray) throw new Error(`${stray[0]} needs TRANSCODA_OIDC_ISSUER`);
    return null;
  }
  const issuer = parseIssuer(env.issuer as string);
  if (blank(env.clientId)) throw new Error('TRANSCODA_OIDC_ISSUER needs TRANSCODA_OIDC_CLIENT_ID');
  const roleMap = blank(env.roleMap) ? null : parseRoleMap(env.roleMap as string);
  const autoCreate = parseAutoCreate(env.autoCreate);
  // A new account needs a role, and only the map can give one.
  if (autoCreate && roleMap === null) {
    throw new Error('TRANSCODA_OIDC_AUTO_CREATE needs TRANSCODA_OIDC_ROLE_MAP');
  }
  return {
    issuer,
    clientId: (env.clientId as string).trim(),
    clientSecret: parseSecret(env, readFile),
    name: parseName(env.name),
    scopes: parseScopes(env.scopes),
    groupsClaim: parseGroupsClaim(env.groupsClaim),
    roleMap,
    autoCreate,
    logout: parseLogout(env.logout),
    sessionDays: parseSessionDays(env.sessionDays),
  };
}

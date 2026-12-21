import { ROLE_IDS, type RoleId } from '@transcoda/shared';
import type { RoleMap } from '../../platform/oidc-config.ts';

/**
 * What Transcoda reads from a validated ID token (or the provider's userinfo) besides `iss` and
 * `sub`. None of it ever finds an account: the user name is only a suggestion for a new account's
 * name, and the groups only pick a role through the configured map.
 */
export interface SignInClaims {
  preferredUsername: string | null;
  email: string | null;
  /** The groups claim's values; null when the claim is missing (not the same as no groups). */
  groups: string[] | null;
}

const MAX_GROUPS = 1000;
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);

/**
 * The claims, from a token's or userinfo's JSON. The groups claim may be a list of strings or one
 * string; anything else in it is ignored. Its name is looked up as written, so a namespaced claim
 * such as `https://example.com/groups` works.
 */
export function readClaims(raw: Record<string, unknown>, groupsClaim: string): SignInClaims {
  const value = Object.hasOwn(raw, groupsClaim) ? raw[groupsClaim] : undefined;
  let groups: string[] | null = null;
  if (Array.isArray(value)) {
    groups = value.filter((g): g is string => typeof g === 'string').slice(0, MAX_GROUPS);
  } else if (typeof value === 'string') {
    groups = [value];
  }
  return {
    preferredUsername: text(raw.preferred_username),
    email: text(raw.email),
    groups,
  };
}

/**
 * The role the person's groups give, the most powerful one when several match (`ROLE_IDS` order);
 * null when none does. Group names are compared exactly.
 */
export function roleFromGroups(map: RoleMap, groups: readonly string[]): RoleId | null {
  const have = new Set(groups);
  return ROLE_IDS.find((role) => (map[role] ?? []).some((g) => have.has(g))) ?? null;
}

const NAME_MAX = 64;
const SUFFIX_ROOM = 4;
const MAX_TRIES = 999;

/** A candidate made fit for `UsernameSchema`: letters, digits, dots, dashes and underscores. */
function fitName(value: string | null): string | null {
  if (value === null) return null;
  const name = value
    .normalize('NFKD')
    .replace(/[^a-z0-9._-]+/gi, '-')
    .replace(/^[-._]+|[-._]+$/g, '')
    .slice(0, NAME_MAX - SUFFIX_ROOM)
    .replace(/[-._]+$/, '');
  return name === '' ? null : name;
}

/**
 * A name for an account made at first sign-in: `preferred_username`, else the part of the email
 * before `@`, else the subject; with `-2`, `-3`, ... when another account has it. It is only a
 * display name: sign-ins find the account by `(issuer, subject)`.
 */
export function deriveUsername(
  claims: SignInClaims,
  subject: string,
  taken: (name: string) => boolean,
): string {
  const local = claims.email === null ? null : (claims.email.split('@')[0] ?? null);
  const base =
    fitName(claims.preferredUsername) ?? fitName(local) ?? fitName(subject) ?? 'sso-user';
  if (!taken(base)) return base;
  for (let n = 2; n <= MAX_TRIES; n++) {
    const name = `${base}-${n}`;
    if (!taken(name)) return name;
  }
  return `${base.slice(0, NAME_MAX - 9)}-${crypto.randomUUID().slice(0, 8)}`;
}

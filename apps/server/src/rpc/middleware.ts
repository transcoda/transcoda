import { type Implementer, implement, ORPCError } from '@orpc/server';
import { contract, errorDefs } from '@transcoda/contract';
import { missingPermissionText, type Permission } from '@transcoda/shared';
import { CSRF_HEADER, verifyCsrfToken } from '../auth/csrf.ts';
import { checkOrigin, hostnameOf } from '../auth/host-check.ts';
import { requestHost } from '../auth/request-info.ts';
import type { AuthContext, ServerContext } from './context.ts';

/**
 * The contract implementer every procedure is built from. Named rather than inferred, as the
 * router is (`rpc/router.ts`): the inferred type is past what the compiler will write out (TS7056).
 */
export const os: Implementer<typeof contract, ServerContext & Record<never, never>, ServerContext> =
  implement(contract).$context<ServerContext>();

type SessionAuth = Extract<AuthContext, { kind: 'session' }>;
/** A signed-in caller: a session or an API token, both carrying `user`. */
type UserAuth = Exclude<AuthContext, { kind: 'none' }>;

/**
 * A contract-defined error, built exactly as the handler `errors.X()` proxy builds it. Middlewares
 * see the union of every procedure's error map, so the typed proxy is not usable here; every
 * procedure these middlewares guard declares the codes raised (see contract errors.ts).
 */
function contractError(
  code: 'UNAUTHORIZED' | 'FORBIDDEN' | 'CSRF_FAILED',
  message?: string,
): ORPCError<string, unknown> {
  const def = errorDefs[code];
  return new ORPCError(code, {
    defined: true,
    status: def.status,
    message: message ?? def.message,
  });
}

/** GET procedures are reads; everything else (POST, PUT, PATCH, DELETE, default POST) mutates. */
function isMutation(procedure: { '~orpc': { route: { method?: string } } }): boolean {
  return (procedure['~orpc'].route.method ?? 'POST').toUpperCase() !== 'GET';
}

/**
 * Cookie-authenticated mutations need a trusted Origin/Referer (or, when both are absent,
 * `Sec-Fetch-Site: same-origin|none`) and the session-bound CSRF token.
 */
function sessionCsrfOk(context: ServerContext, auth: SessionAuth): boolean {
  const { req, deps } = context;
  const origin = checkOrigin(req, deps.allowedHosts());
  const fetchSite = req.headers.get('sec-fetch-site')?.toLowerCase();
  const originOk =
    origin === 'ok' ||
    (origin === 'absent' && (fetchSite === 'same-origin' || fetchSite === 'none'));
  if (!originOk) return false;
  return verifyCsrfToken(deps.secretKey, auth.sessionIdHash, req.headers.get(CSRF_HEADER));
}

/**
 * Same-origin guard for the public, cookie-issuing procedures (setup, login), which have no
 * session to bind a CSRF token to. Rejects `Sec-Fetch-Site: cross-site`, and an Origin (else
 * Referer) whose hostname is neither the request's effective host (`host`, see `requestHost`)
 * nor an allowed host. Requests with neither Origin nor Referer (curl, scripts) pass.
 */
export function sameOriginOk(req: Request, host: string | null, allowedHosts: string[]): boolean {
  if (req.headers.get('sec-fetch-site')?.toLowerCase() === 'cross-site') return false;
  const raw = req.headers.get('origin') ?? req.headers.get('referer');
  if (raw === null) return true;
  let source: string | null;
  try {
    source = hostnameOf(new URL(raw).host);
  } catch {
    source = null; // includes `Origin: null`
  }
  if (source === null) return false;
  return source === hostnameOf(host) || allowedHosts.includes(source);
}

/**
 * What a procedure needs, as its guard declares it (docs/dev/server-api.md, "Auth"). Every
 * procedure uses exactly one guard from this file; `router.permissions.test.ts` reads the
 * declarations off the router and fails on a procedure without one.
 * - `public`: anyone (`auth.me`, health; setup and login are same-origin checked).
 * - `signed-in`: any signed-in person, about their own account (sign out, tokens, password).
 * - `permission`: a caller holding any of `anyOf`: a session through its role, a token through
 *   its effective scopes.
 * `humanOnly` is the refusal every API token gets whatever its scopes (a person's browser session
 * only); null when a token may call it.
 */
export type Requirement =
  | { kind: 'public' }
  | { kind: 'signed-in'; humanOnly: string | null }
  | { kind: 'permission'; anyOf: readonly Permission[]; humanOnly: string | null };

const declared = new WeakMap<object, Requirement>();

function declare<T extends object>(middleware: T, requirement: Requirement): T {
  declared.set(middleware, requirement);
  return middleware;
}

/** The requirements a procedure's guards declare, in the order they run. */
export function requirementsOf(procedure: {
  '~orpc': { middlewares: readonly unknown[] };
}): Requirement[] {
  return procedure['~orpc'].middlewares.flatMap((m) => {
    const found = typeof m === 'function' ? declared.get(m) : undefined;
    return found ? [found] : [];
  });
}

/** Public procedure guarded by `sameOriginOk` (CSRF_FAILED otherwise). */
export const requireSameOrigin = declare(
  os.middleware(({ context, next }) => {
    const { req, remoteAddr, deps } = context;
    const host = requestHost(req, remoteAddr, deps.trustedProxies);
    if (!sameOriginOk(req, host, deps.allowedHosts())) throw contractError('CSRF_FAILED');
    return next();
  }),
  { kind: 'public' },
);

/** No checks; marks a procedure as intentionally public. */
export const publicProcedure = declare(
  os.middleware(({ next }) => next()),
  { kind: 'public' },
);

/**
 * A signed-in person's browser session, about their own account (token management, sign out): no
 * API token (UNAUTHORIZED), CSRF protection for mutations, no permission needed.
 */
export const requireSession = declare(
  os.middleware(({ context, next, procedure }) => {
    const { auth } = context;
    if (auth.kind !== 'session') throw contractError('UNAUTHORIZED');
    if (isMutation(procedure) && !sessionCsrfOk(context, auth)) throw contractError('CSRF_FAILED');
    return next({ context: { auth } });
  }),
  { kind: 'signed-in', humanOnly: null },
);

/**
 * Every session-only guard: no caller is 401; every API token is refused with FORBIDDEN and
 * `refusal`, whatever its scopes; a mutation is CSRF-checked; a session whose role grants none of
 * `anyOf` is refused with what it needs (null: any signed-in person). Narrows `context.auth` to
 * the session.
 */
function humanGuard(anyOf: readonly Permission[] | null, refusal: string) {
  return declare(
    os.middleware(({ context, next, procedure }) => {
      const { auth } = context;
      if (auth.kind === 'none') throw contractError('UNAUTHORIZED');
      if (auth.kind === 'token') throw contractError('FORBIDDEN', refusal);
      if (isMutation(procedure) && !sessionCsrfOk(context, auth)) {
        throw contractError('CSRF_FAILED');
      }
      if (anyOf !== null && !anyOf.some((p) => auth.permissions.includes(p))) {
        throw contractError('FORBIDDEN', missingPermissionText(anyOf));
      }
      return next({ context: { auth } });
    }),
    anyOf === null
      ? { kind: 'signed-in', humanOnly: refusal }
      : { kind: 'permission', anyOf, humanOnly: refusal },
  );
}

/**
 * A person's browser session, about their own account (password, release notes seen): every API
 * token is refused with FORBIDDEN and `refusal`. No permission needed.
 */
export function requireHumanSessionWith(refusal: string) {
  return humanGuard(null, refusal);
}

/**
 * A person's browser session whose role grants `permission`: every API token is refused with
 * FORBIDDEN and `refusal`, whatever its scopes (activation, settings, plugins, backups, ...).
 */
export function requireHumanPermission(permission: Permission, refusal: string) {
  return humanGuard([permission], refusal);
}

/** The activation routes' guard: `workflows:activate`, refusal "Activation is a UI action". */
export const requireHumanSession = requireHumanPermission(
  'workflows:activate',
  'Activation is a UI action',
);

/**
 * A session (CSRF-checked for mutations) whose role grants `permission`, or an API token whose
 * effective scopes hold it. Narrows `context.auth` to the signed-in caller, so handlers can read
 * `context.auth.user`.
 */
export function requirePermission(permission: Permission) {
  return requireAnyPermission(permission);
}

/** As {@link requirePermission}, passing when the caller holds any of `anyOf` (each exact). */
export function requireAnyPermission(...anyOf: Permission[]) {
  return declare(
    os.middleware(({ context, next, procedure }) => {
      const { auth: caller } = context;
      if (caller.kind === 'none') throw contractError('UNAUTHORIZED');
      if (caller.kind === 'session' && isMutation(procedure) && !sessionCsrfOk(context, caller)) {
        throw contractError('CSRF_FAILED');
      }
      if (!anyOf.some((p) => caller.permissions.includes(p))) {
        const names = anyOf.map((p) => `"${p}"`).join(' or ');
        throw contractError(
          'FORBIDDEN',
          caller.kind === 'token'
            ? `The token needs the ${names} scope`
            : missingPermissionText(anyOf),
        );
      }
      const auth: UserAuth = caller;
      return next({ context: { auth } });
    }),
    { kind: 'permission', anyOf, humanOnly: null },
  );
}

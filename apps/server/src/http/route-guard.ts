import { missingPermissionText, type Permission } from '@transcoda/shared';
import type { Context } from 'hono';
import { requestHost } from '../auth/request-info.ts';
import type { AppDeps } from '../rpc/context.ts';
import { sameOriginOk } from '../rpc/middleware.ts';
import type { ResolvedAuth } from './auth-context.ts';

/**
 * What a plain HTTP route needs, as a procedure's guard declares it (`Requirement` in
 * `rpc/middleware.ts`; docs/dev/server-api.md, "Auth"). Every route in this folder exports one,
 * and `route-guard.routes.test.ts` checks that every route mounted beside the contract has one.
 */
export interface RouteRule {
  /** What the caller needs; null: any signed-in person. */
  permission: Permission | null;
  /** The refusal every API token gets whatever its scopes; null when a token may call it. */
  humanOnly: string | null;
  /** A session's request must be same-origin (`sameOriginOk`): the file routes. */
  sameOrigin: boolean;
  /**
   * Anyone may call it, signed in or not: the single sign-on routes, which a person reaches before
   * they have a session. `route-guard.routes.test.ts` accepts it only from a short list.
   */
  public?: true;
  /**
   * A remote worker's own token only (`http/workers/`): the route checks it itself, and every
   * session and other token is refused. `route-guard.routes.test.ts` accepts it only from a short
   * list.
   */
  worker?: true;
}

/** The refusal of a token without the scope a route or procedure needs. */
export function tokenNeeds(permission: Permission): string {
  return `The token needs the "${permission}" scope`;
}

/**
 * Checks the caller against `rule`: null when it may go on, else the refusal to send (401 for no
 * caller, 403 FORBIDDEN or CSRF_FAILED). `unauthorizedHeaders` go on the 401 (the scrape's
 * `WWW-Authenticate`).
 */
export function guardRoute(
  c: Context,
  deps: Pick<AppDeps, 'trustedProxies' | 'allowedHosts'>,
  resolved: ResolvedAuth,
  remoteAddr: string,
  rule: RouteRule,
  unauthorizedHeaders: Record<string, string> = {},
): Response | null {
  if (rule.public) return null;
  const { auth } = resolved;
  if (rule.worker) {
    return c.json({ code: 'UNAUTHORIZED', message: 'A worker token is required' }, 401);
  }
  if (auth.kind === 'none') {
    return c.json(
      { code: 'UNAUTHORIZED', message: 'Authentication required' },
      401,
      unauthorizedHeaders,
    );
  }
  if (auth.kind === 'token') {
    if (rule.humanOnly !== null) return c.json({ code: 'FORBIDDEN', message: rule.humanOnly }, 403);
    if (rule.permission !== null && !auth.permissions.includes(rule.permission)) {
      return c.json({ code: 'FORBIDDEN', message: tokenNeeds(rule.permission) }, 403);
    }
    return null;
  }
  if (rule.sameOrigin) {
    const host = requestHost(c.req.raw, remoteAddr, deps.trustedProxies);
    if (!sameOriginOk(c.req.raw, host, deps.allowedHosts())) {
      return c.json({ code: 'CSRF_FAILED', message: 'Cross-site request refused' }, 403);
    }
  }
  if (rule.permission !== null && !auth.permissions.includes(rule.permission)) {
    return c.json({ code: 'FORBIDDEN', message: missingPermissionText([rule.permission]) }, 403);
  }
  return null;
}

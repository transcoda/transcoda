import type { User } from '@transcoda/contract';
import type { SsoErrorCode } from '@transcoda/shared';
import type { Context } from 'hono';
import { userActor } from '../auth/audit.ts';
import {
  clearOidcCookie,
  OIDC_COOKIE,
  oidcCookie,
  readCookie,
  SESSION_COOKIE,
  sessionCookie,
} from '../auth/cookies.ts';
import type { RoleSync } from '../auth/oidc/accounts.ts';
import { OidcFlowError } from '../auth/oidc/provider.ts';
import { withSsoParam } from '../auth/oidc/return-to.ts';
import { STATE_TTL_MS } from '../auth/oidc/state-store.ts';
import { clientIp, isHttps, requestHost } from '../auth/request-info.ts';
import { setLastSignIn } from '../db/repos/users.ts';
import { recordAudit } from '../rpc/audit.ts';
import type { AppDeps, ServerContext } from '../rpc/context.ts';
import { sameOriginOk } from '../rpc/middleware.ts';
import type { ResolvedAuth } from './auth-context.ts';
import { guardRoute, type RouteRule } from './route-guard.ts';

/**
 * Who may call them (docs/dev/server-api.md, "Auth"): anyone, since a person signs in here before
 * they have a session. The flow itself is the guard: the state, the `tcd_oidc` cookie and PKCE
 * bind a callback to the start, linking needs the signed-in session that started it, and failures
 * are rate-limited per client address.
 */
export const SSO_START_RULE: RouteRule = {
  permission: null,
  humanOnly: null,
  sameOrigin: false,
  public: true,
};
export const SSO_CALLBACK_RULE: RouteRule = { ...SSO_START_RULE };

const LOGIN_PATH = '/login';

/** A 302 to a path on this server (or the provider), never cached, with the cookies to set. */
function redirect(location: string, cookies: string[]): Response {
  const headers = new Headers({ location, 'cache-control': 'no-store' });
  for (const cookie of cookies) headers.append('set-cookie', cookie);
  return new Response(null, { status: 302, headers });
}

/** The rate limit's key: its own, apart from password sign-in and the invite links. */
function rateKeys(c: Context, deps: AppDeps, remoteAddr: string): string[] {
  return [`sso-ip:${clientIp(c.req.raw, remoteAddr, deps.trustedProxies)}`];
}

const notConfigured = (c: Context) =>
  c.json({ code: 'NOT_FOUND', message: 'Single sign-on is not set up' }, 404);

/**
 * `GET /api/auth/oidc/start?intent=signin|link[&returnTo=/path]`: sends the browser to the
 * provider. `link` adds the identity to the signed-in person's own account and needs their browser
 * session, from this site. A start that fails counts against the rate limit, as a failed callback
 * does; pending sign-ins are capped (`STATE_MAX_ENTRIES`).
 */
export async function oidcStartResponse(
  c: Context,
  deps: AppDeps,
  resolved: ResolvedAuth,
  remoteAddr: string,
): Promise<Response> {
  const refused = guardRoute(c, deps, resolved, remoteAddr, SSO_START_RULE);
  if (refused) return refused;
  const { oidc } = deps;
  if (oidc === null) return notConfigured(c);
  const intent = c.req.query('intent') ?? 'signin';
  if (intent !== 'signin' && intent !== 'link') {
    return c.json({ code: 'BAD_REQUEST', message: 'intent must be signin or link' }, 400);
  }
  let userId: string | null = null;
  if (intent === 'link') {
    // A person's own browser session only: never a token, never started from another site.
    if (resolved.auth.kind !== 'session') return redirect(LOGIN_PATH, []);
    const host = requestHost(c.req.raw, remoteAddr, deps.trustedProxies);
    if (!sameOriginOk(c.req.raw, host, deps.allowedHosts())) {
      return c.json({ code: 'CSRF_FAILED', message: 'Cross-site request refused' }, 403);
    }
    userId = resolved.auth.user.id;
  }
  const errorPath = (code: SsoErrorCode) =>
    withSsoParam(intent === 'link' ? '/settings/account' : LOGIN_PATH, code);
  const keys = rateKeys(c, deps, remoteAddr);
  if (!deps.limiter.check(keys).allowed) return redirect(errorPath('rate_limited'), []);
  let started: { url: URL; binding: string };
  try {
    started = await oidc.start({ intent, returnTo: c.req.query('returnTo') ?? null, userId });
  } catch (err) {
    if (err instanceof OidcFlowError) {
      deps.limiter.recordFailure(keys);
      return redirect(errorPath('provider'), []);
    }
    throw err;
  }
  const secure = isHttps(c.req.raw, remoteAddr, deps.trustedProxies);
  return redirect(started.url.href, [
    oidcCookie(started.binding, { secure, maxAgeSeconds: STATE_TTL_MS / 1000 }),
  ]);
}

/**
 * `GET /api/auth/oidc/callback`: where the provider sends the browser back. Any failure returns
 * to the page the sign-in came from with `?sso=<code>` (a fixed list; the provider's own text is
 * only logged) and is recorded as `auth.sso_failed`. A sign-in ends whatever session the browser
 * had and starts a new one (no session fixation); linking keeps the session.
 */
export async function oidcCallbackResponse(
  c: Context,
  deps: AppDeps,
  resolved: ResolvedAuth,
  remoteAddr: string,
): Promise<Response> {
  const refused = guardRoute(c, deps, resolved, remoteAddr, SSO_CALLBACK_RULE);
  if (refused) return refused;
  const { oidc } = deps;
  if (oidc === null) return notConfigured(c);
  const secure = isHttps(c.req.raw, remoteAddr, deps.trustedProxies);
  const clearBinding = clearOidcCookie({ secure });
  const keys = rateKeys(c, deps, remoteAddr);
  if (!deps.limiter.check(keys).allowed) {
    return redirect(withSsoParam(LOGIN_PATH, 'rate_limited'), [clearBinding]);
  }
  const cookies = c.req.header('cookie') ?? null;
  const result = await oidc.finish({
    query: new URL(c.req.url).searchParams,
    binding: readCookie(cookies, OIDC_COOKIE),
    sessionUserId: resolved.auth.kind === 'session' ? resolved.auth.user.id : null,
  });
  const context: ServerContext = { req: c.req.raw, remoteAddr, auth: resolved.auth, deps };
  if (!result.ok) {
    deps.limiter.recordFailure(keys);
    recordAudit(context, 'auth.sso_failed', {
      actor: {
        kind: 'anonymous',
        userId: result.user?.id ?? null,
        name: result.user?.username ?? null,
        tokenId: null,
        tokenName: null,
      },
      details: { code: result.code },
    });
    const back = result.intent === 'link' && result.returnTo ? result.returnTo : LOGIN_PATH;
    return redirect(withSsoParam(back, result.code), [clearBinding]);
  }
  deps.limiter.recordSuccess(keys);
  const { user } = result;
  if (result.intent === 'link') {
    recordAudit(context, 'user.identity_linked', {
      target: { kind: 'user', id: user.id, name: user.username },
      details: { provider: 'oidc' },
    });
    return redirect(withSsoParam(result.returnTo, 'linked'), [clearBinding]);
  }
  const target = { kind: 'user', id: user.id, name: user.username };
  const actor = userActor(user);
  if (result.intent === 'invite') {
    recordAudit(context, 'user.identity_linked', {
      actor,
      target,
      details: { provider: 'oidc', via: 'link' },
    });
    if (result.kind === 'invite') {
      recordAudit(context, 'user.invite_used', { actor, target, details: { method: 'sso' } });
    }
    if (result.revokeTokens) {
      recordAudit(context, 'user.tokens_revoked', {
        actor,
        target,
        details: { count: result.tokensRevoked, reason: 'sso_link' },
      });
    }
  } else if (result.created) {
    recordAudit(context, 'user.created_via_sso', { actor, target, details: { role: user.role } });
  }
  recordRoleSync(context, user, result.sync);
  // Whoever this browser was signed in as before, that session ends and a new id starts.
  const previous = readCookie(cookies, SESSION_COOKIE);
  if (previous) deps.sessions.revoke(previous);
  const session = deps.sessions.create(user.id, 'oidc');
  setLastSignIn(deps.db, user.id, deps.now());
  recordAudit(context, 'auth.signed_in', { actor, details: { method: 'oidc' } });
  return redirect(result.returnTo, [
    clearBinding,
    sessionCookie(session.id, { secure, expires: session.expiresAt }),
  ]);
}

/**
 * The audit entry (and, for the last admin, the warning in the log) for a role set from the
 * provider's groups at sign-in.
 */
function recordRoleSync(context: ServerContext, user: User, sync: RoleSync): void {
  const target = { kind: 'user', id: user.id, name: user.username };
  if (sync.kind === 'changed') {
    recordAudit(context, 'user.role_synced', {
      actor: userActor(user),
      target,
      details: { from: sync.from, to: sync.to },
    });
  } else if (sync.kind === 'kept_admin') {
    context.deps.log.warn({
      msg: 'single sign-on: the groups would demote the last active admin; the account stays admin',
      user: user.username,
      wanted: sync.wanted,
    });
    recordAudit(context, 'user.role_synced', {
      actor: userActor(user),
      target,
      details: { from: 'admin', to: 'admin', wanted: sync.wanted, reason: 'last_admin' },
    });
  }
}

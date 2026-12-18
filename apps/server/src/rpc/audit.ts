import type { AuditActor, AuditDetailValue, AuditTarget, AuditVia } from '@transcoda/contract';
import type { AuditAction } from '@transcoda/shared';
import { tokenActor, userActor } from '../auth/audit.ts';
import { clientIp } from '../auth/request-info.ts';
import { findTokenName } from '../db/repos/tokens.ts';
import type { AuthContext, ServerContext } from './context.ts';

/** The caller as the audit log names them; anonymous when nobody is signed in. */
export function actorOf(context: Pick<ServerContext, 'auth' | 'deps'>): AuditActor {
  const { auth } = context;
  if (auth.kind === 'session') return userActor(auth.user);
  if (auth.kind === 'token') {
    return tokenActor(auth.user, {
      id: auth.tokenId,
      name: findTokenName(context.deps.db, auth.tokenId),
    });
  }
  return { kind: 'anonymous', userId: null, name: null, tokenId: null, tokenName: null };
}

/** How the call came in: a browser session, the REST API with a token, or an MCP tool. */
export function viaOf(context: Pick<ServerContext, 'via'> & { auth: AuthContext }): AuditVia {
  if (context.via === 'mcp') return 'mcp';
  return context.auth.kind === 'token' ? 'api' : 'session';
}

/**
 * A URL as an audit entry may hold it: scheme, host and path only. A user name, password, query
 * or fragment can carry a credential, so they are never stored.
 */
export function urlForAudit(raw: string): string {
  try {
    const u = new URL(raw);
    return `${u.protocol}//${u.host}${u.pathname}`;
  } catch {
    return '(not a URL)';
  }
}

/**
 * Records one audit entry for the procedure that is running: the caller (or `actor`, for sign-in
 * and setup, where the caller is the account just signed in), how they came in, their address,
 * the target and details. Call it after the change succeeded. Details never hold a secret.
 */
export function recordAudit(
  context: ServerContext,
  action: AuditAction,
  what: {
    target?: AuditTarget | null;
    details?: Record<string, AuditDetailValue>;
    actor?: AuditActor;
  } = {},
): void {
  const { deps } = context;
  deps.audit.record({
    action,
    actor: what.actor ?? actorOf(context),
    via: viaOf(context),
    ip: clientIp(context.req, context.remoteAddr, deps.trustedProxies) || null,
    target: what.target ?? null,
    details: what.details ?? {},
  });
}

import { type Permission, permissionsOf } from '@transcoda/shared';
import { findUserById } from '../db/repos/users.ts';
import type { AppDeps, AuthContext } from './context.ts';

/**
 * What the caller of a long-lived request may do now; null when it may do nothing any more: its
 * session ended or its token was revoked or expired, or its account was disabled. A token's
 * permissions are its effective scopes now, so a narrowed role narrows it. Nothing is slid or
 * recorded as a use. An open event stream checks it on every heartbeat (procedures/events.ts).
 */
export function currentPermissions(
  auth: AuthContext,
  deps: Pick<AppDeps, 'db' | 'sessions' | 'tokens'>,
): readonly Permission[] | null {
  if (auth.kind === 'none') return null;
  if (auth.kind === 'token') return deps.tokens.recheck(auth.tokenId)?.scopes ?? null;
  if (deps.sessions.ownerOf(auth.sessionIdHash) !== auth.user.id) return null;
  const user = findUserById(deps.db, auth.user.id);
  return user ? permissionsOf(user.role) : null;
}

import type { Actor } from '@transcoda/contract';
import type { Database } from '../open.ts';
import { findTokenName } from './tokens.ts';
import { usernameOf } from './users.ts';

/**
 * Who did something, for a record's "by <name> via token '<name>'": the user's name as it is now
 * (null for one that is gone, or a system id such as `system:upgrade`) and the token's, when it
 * went through one (a revoked or deleted token keeps its id; a deleted one has no name).
 */
export function actorFor(db: Database, userId: string, tokenId: string | null): Actor {
  return {
    userId,
    username: usernameOf(db, userId),
    token: tokenId === null ? null : { id: tokenId, name: findTokenName(db, tokenId) },
  };
}

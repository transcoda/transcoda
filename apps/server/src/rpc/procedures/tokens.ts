import { InvalidTokenExpiryError, TokenScopeNotAllowedError } from '../../auth/tokens.ts';
import { findTokenName } from '../../db/repos/tokens.ts';
import { recordAudit } from '../audit.ts';
import { os, requireSession } from '../middleware.ts';

// Token management is session-only: an API token can never create, list or revoke tokens. Every
// signed-in person manages their own; a token's scopes never go beyond the person's role.
export const create = os.tokens.create.use(requireSession).handler(({ context, input, errors }) => {
  try {
    const created = context.deps.tokens.create(context.auth.user.id, input);
    recordAudit(context, 'token.created', {
      target: { kind: 'token', id: created.id, name: created.name },
      details: { scopes: created.scopes, expiresAt: created.expiresAt },
    });
    return created;
  } catch (e) {
    if (e instanceof InvalidTokenExpiryError) throw errors.INVALID_EXPIRY({ message: e.message });
    if (e instanceof TokenScopeNotAllowedError) throw errors.FORBIDDEN({ message: e.message });
    throw e;
  }
});

export const list = os.tokens.list
  .use(requireSession)
  .handler(({ context }) => context.deps.tokens.list(context.auth.user.id));

export const revoke = os.tokens.revoke.use(requireSession).handler(({ context, input, errors }) => {
  const name = findTokenName(context.deps.db, input.id);
  if (!context.deps.tokens.revoke(context.auth.user.id, input.id)) throw errors.NOT_FOUND();
  recordAudit(context, 'token.revoked', { target: { kind: 'token', id: input.id, name } });
  return { ok: true as const };
});

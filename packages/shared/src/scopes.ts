/**
 * The permissions an API token can carry, its scopes. Each is also a permission a role grants
 * (`permissions.ts`); a token's effective scopes are its own scopes that its owner's role still
 * grants. A new scope goes here and in the roles that get it.
 */
export const TOKEN_SCOPES = [
  'read',
  'plan',
  'jobs:create',
  'jobs:manage',
  'jobs:approve',
  'workflows:write',
  // Adds or changes Script node code; never implied by `workflows:write` (docs/script-node.md).
  'workflows:scripts',
  'libraries:write',
  'audit:read',
  'metrics',
] as const;

export type TokenScope = (typeof TOKEN_SCOPES)[number];

export function isTokenScope(value: unknown): value is TokenScope {
  return typeof value === 'string' && (TOKEN_SCOPES as readonly string[]).includes(value);
}

/**
 * The scope of a remote worker's token (docs/workers.md). Not a `TokenScope`: no role grants it,
 * the API tokens page never offers it, and a token holds it alone, bound to one worker. It is
 * accepted by the worker routes only; every procedure, `/mcp`, `/metrics` and the trigger webhooks
 * treat a worker's token as no token at all.
 */
export const WORKER_SCOPE = 'worker';

import { os, requirePermission } from '../middleware.ts';

// A session, or a token with `audit:read` (its own scope: `read` alone never shows who did what).
// Read-only: nothing in the API changes or deletes an entry; only the retention prune removes them.
export const list = os.audit.list
  .use(requirePermission('audit:read'))
  .handler(({ context, input }) => context.deps.audit.list(input));

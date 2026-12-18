import { oc } from '@orpc/contract';
import { authedErrors } from '../errors.ts';
import { AuditListInputSchema, AuditListOutputSchema } from '../schemas/audit.ts';

export const audit = {
  /** A session, or a token with `audit:read` (`list_audit_log` over MCP). Read-only: nothing changes an entry. */
  list: oc
    .route({
      method: 'GET',
      path: '/audit',
      tags: ['audit'],
      summary: 'The audit log: who changed what, newest first',
      description:
        'Sign-ins, tokens, workflows, plugins, settings, libraries, approvals and the recycle folder. Filter by action or area, actor and time; page with `before`. Entries never hold a secret.',
    })
    .errors(authedErrors)
    .input(AuditListInputSchema)
    .output(AuditListOutputSchema),
};

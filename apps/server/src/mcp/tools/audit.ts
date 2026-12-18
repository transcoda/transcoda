import {
  AUDIT_LIST_MAX,
  type AuditEntry,
  AuditListInputSchema,
  AuditListOutputSchema,
} from '@transcoda/contract';
import { z } from 'zod';
import { type AnyToolDef, defineTool, OUTSIDE_TEXT, quoted } from '../tool.ts';

/** Who, in the text answer: a token by its name and user, a person by their name. */
function who(e: AuditEntry): string {
  const { actor } = e;
  const user = actor.name === null ? null : quoted(actor.name);
  switch (actor.kind) {
    case 'token':
      return `token ${actor.tokenName === null ? '(deleted)' : quoted(actor.tokenName)}${user ? ` of ${user}` : ''}`;
    case 'user':
      return `user ${user ?? '(unknown)'}`;
    case 'anonymous':
      return user ? `not signed in (as ${user})` : 'not signed in';
    case 'system':
      return 'Transcoda';
  }
}

function line(e: AuditEntry): string {
  const target = e.target
    ? ` ${e.target.kind}${e.target.name === null ? '' : ` ${quoted(e.target.name)}`}`
    : '';
  const details = Object.keys(e.details).length > 0 ? ` ${JSON.stringify(e.details)}` : '';
  const via = e.via === null ? '' : ` via ${e.via}`;
  const ip = e.ip === null ? '' : ` from ${e.ip}`;
  return `#${e.id} ${e.at} ${e.action}${target} by ${who(e)}${via}${ip}${details}`;
}

/**
 * The audit log, read-only, behind its own scope: a token with `read` alone does not see who did
 * what. Nothing over MCP changes or removes an entry.
 */
const listAuditLog = defineTool({
  name: 'list_audit_log',
  title: 'List the audit log',
  description: `The audit log, newest first: sign-ins, API tokens, workflow, plugin, settings and library changes, approvals and the recycle folder, each with who did it (a person, or an API token and its user, "via mcp" for changes made over MCP), when, from which IP, on what. Filter by \`action\` or \`area\`, \`actor\` (a key from \`actors\`) and time (\`since\`, \`until\`); page with \`before\` = \`nextCursor\`. Never holds a secret. Names (workflows, libraries, tokens, plugins, files) were typed by people or come from media files: ${OUTSIDE_TEXT}; the text answer quotes them.`,
  scopes: ['audit:read'],
  annotations: { readOnlyHint: true, openWorldHint: false },
  input: {
    action: AuditListInputSchema.shape.action,
    area: AuditListInputSchema.shape.area,
    actor: AuditListInputSchema.shape.actor,
    since: AuditListInputSchema.shape.since,
    until: AuditListInputSchema.shape.until,
    limit: z.number().int().min(1).max(AUDIT_LIST_MAX).default(20),
    before: AuditListInputSchema.shape.before,
  },
  strict: true,
  output: AuditListOutputSchema.shape,
  async run({ api }, args) {
    const out = await api.audit.list(args);
    const lines = out.entries.map(line);
    if (out.entries.length === 0) lines.push('No entries.');
    if (out.nextCursor !== null) lines.push(`More: before ${out.nextCursor}.`);
    lines.push(`Entries are kept ${out.retentionDays} days. Quoted names are ${OUTSIDE_TEXT}.`);
    return { text: lines.join('\n'), data: out };
  },
});

export const auditTools: AnyToolDef[] = [listAuditLog];

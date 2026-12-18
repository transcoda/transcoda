import { AUDIT_ACTIONS, AUDIT_AREAS, type AuditArea } from '@transcoda/shared';
import { z } from 'zod';

export const AuditActionSchema = z.enum(AUDIT_ACTIONS);
export const AuditAreaSchema = z.enum(AUDIT_AREAS as [AuditArea, ...AuditArea[]]);

/** The most entries one page of `audit.list` returns. */
export const AUDIT_LIST_MAX = 200;

/**
 * Who did it. `user`: a person's browser session. `token`: an API token (`tokenName` is the name
 * it was given), acting for `userId`. `anonymous`: nobody signed in (a failed sign-in; `name` is
 * the account it named, only when that account exists). `system`: Transcoda itself.
 */
export const AuditActorSchema = z.object({
  kind: z.enum(['user', 'token', 'anonymous', 'system']),
  userId: z.string().nullable(),
  /** The user name at the time. */
  name: z.string().nullable(),
  tokenId: z.string().nullable(),
  tokenName: z.string().nullable(),
});

/** How the request came in: the web UI (a session), the REST API, or MCP. */
export const AuditViaSchema = z.enum(['session', 'api', 'mcp']);

/** What the action was on: a workflow, a plugin, a library, a job, a file, a token... */
export const AuditTargetSchema = z.object({
  kind: z.string(),
  id: z.string().nullable(),
  /** Its name at the time (a media file's name only where the action is about that file). */
  name: z.string().nullable(),
});

/** A detail's value: never a secret (a changed secret is named, its value never stored). */
export const AuditDetailValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
  z.array(z.string()),
]);

export const AuditEntrySchema = z.object({
  id: z.number().int(),
  /** ISO-8601, UTC. */
  at: z.string(),
  action: AuditActionSchema,
  actor: AuditActorSchema,
  via: AuditViaSchema.nullable(),
  /** The client's address (behind a trusted proxy, the forwarded one). */
  ip: z.string().nullable(),
  target: AuditTargetSchema.nullable(),
  details: z.record(z.string(), AuditDetailValueSchema),
});

/** One choice of the actor filter: `user:<id>`, `token:<id>`, `anonymous` or `system`. */
export const AuditActorOptionSchema = z.object({
  key: z.string(),
  kind: AuditActorSchema.shape.kind,
  label: z.string(),
});

export const AuditListInputSchema = z.object({
  /** One action. */
  action: AuditActionSchema.optional(),
  /** Every action of one area (`workflow`, `plugin`...). */
  area: AuditAreaSchema.optional(),
  /** An actor key from `actors`: `user:<id>`, `token:<id>`, `anonymous` or `system`. */
  actor: z.string().max(80).optional(),
  /** Entries at or after this time (ISO-8601). */
  since: z.iso.datetime({ offset: true }).optional(),
  /** Entries before this time (ISO-8601). */
  until: z.iso.datetime({ offset: true }).optional(),
  limit: z.number().int().min(1).max(AUDIT_LIST_MAX).default(50),
  /** Keyset cursor: `nextCursor` of the previous page. */
  before: z.number().int().positive().optional(),
});

export const AuditListOutputSchema = z.object({
  /** Newest first. */
  entries: z.array(AuditEntrySchema),
  /** Pass as `before` for the next page; null on the last one. */
  nextCursor: z.number().int().nullable(),
  /** Everyone with an entry still kept, for the actor filter. */
  actors: z.array(AuditActorOptionSchema),
  /** Days an entry is kept (`audit.retentionDays`). */
  retentionDays: z.number().int(),
});

export type AuditActor = z.infer<typeof AuditActorSchema>;
export type AuditVia = z.infer<typeof AuditViaSchema>;
export type AuditTarget = z.infer<typeof AuditTargetSchema>;
export type AuditDetailValue = z.infer<typeof AuditDetailValueSchema>;
export type AuditEntry = z.infer<typeof AuditEntrySchema>;
export type AuditActorOption = z.infer<typeof AuditActorOptionSchema>;
export type AuditListInput = z.infer<typeof AuditListInputSchema>;
export type AuditListOutput = z.infer<typeof AuditListOutputSchema>;

/**
 * The audit log's vocabulary: every action an entry can record, as `<area>.<what happened>`. The
 * server records them (`apps/server/src/auth/audit.ts`), the API and MCP filter by them, and the
 * Settings page words them. A new action is one more string here, in its area's group; the web
 * page's words for it are a `Record` keyed by this list, so the type check asks for them.
 */
export const AUDIT_ACTIONS = [
  // Signing in and out, the first account and passwords. `auth.signed_in` says how (`method`:
  // `local` for a password, `oidc` for single sign-on); a single sign-on that did not work is
  // `auth.sso_failed` with its code.
  'auth.setup',
  'auth.signed_in',
  'auth.sign_in_failed',
  'auth.sso_failed',
  'auth.signed_out',
  'auth.password_changed',
  // API tokens.
  'token.created',
  'token.revoked',
  'token.first_used',
  // Accounts: invites, roles, disabling, and the one-time links that set a password.
  'user.invited',
  'user.link_issued',
  'user.role_changed',
  'user.disabled',
  'user.enabled',
  'user.invite_used',
  'user.password_reset',
  'user.reset_via_cli',
  'user.tokens_revoked',
  // Single sign-on: identities linked to an account or removed from it, an account made at its
  // first sign-in, a role set from the provider's groups, and where an account's role comes from.
  'user.identity_linked',
  'user.identity_unlinked',
  'user.created_via_sso',
  'user.role_synced',
  'user.role_source_changed',
  // Workflows. A save that adds, changes or removes Script node code also records
  // `workflow.script_changed`; an admin accepting an imported workflow's scripts records
  // `workflow.scripts_accepted`.
  'workflow.created',
  'workflow.saved',
  'workflow.duplicated',
  'workflow.renamed',
  'workflow.activated',
  'workflow.deactivated',
  'workflow.deleted',
  'workflow.script_changed',
  'workflow.scripts_accepted',
  // Plugins and their catalogs.
  'plugin.installed',
  'plugin.updated',
  'plugin.removed',
  'plugin.enabled',
  'plugin.disabled',
  'plugin.settings_changed',
  'plugin.catalog_added',
  'plugin.catalog_removed',
  // Server settings.
  'settings.changed',
  // Remote workers: added (with their token), disabled or enabled, removed (the token revoked).
  'worker.added',
  'worker.disabled',
  'worker.enabled',
  'worker.removed',
  // Libraries.
  'library.created',
  'library.changed',
  'library.deleted',
  // Results waiting at an Approval step (approving lets the result replace the original).
  'job.approved',
  'job.rejected',
  // The recycle folder: originals restored, and recycled originals deleted for good.
  'recycle.restored',
  'recycle.deleted',
  'recycle.emptied',
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/** The part of an action before the dot; the filter groups actions by it. */
export type AuditArea = AuditAction extends `${infer A}.${string}` ? A : never;

export function auditAreaOf(action: AuditAction): AuditArea {
  return action.slice(0, action.indexOf('.')) as AuditArea;
}

/** Each area once, in the order of `AUDIT_ACTIONS`. */
export const AUDIT_AREAS: readonly AuditArea[] = [...new Set(AUDIT_ACTIONS.map(auditAreaOf))];

export function isAuditAction(value: unknown): value is AuditAction {
  return typeof value === 'string' && (AUDIT_ACTIONS as readonly string[]).includes(value);
}

/** Days an entry is kept while `audit.retentionDays` has no row. */
export const AUDIT_RETENTION_DAYS_DEFAULT = 180;
/** The bounds of "Keep entries for", in days. */
export const AUDIT_RETENTION_DAYS_MIN = 1;
export const AUDIT_RETENTION_DAYS_MAX = 3650;

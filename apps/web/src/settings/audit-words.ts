import type { AuditActor, AuditDetailValue, AuditEntry, AuditVia } from '@transcoda/contract';
import { type AuditAction, type AuditArea, isRoleId, ROLES } from '@transcoda/shared';
import { fmtBytes } from '../lib/bytes.ts';

/**
 * How the audit log page words each action. Keyed by `AUDIT_ACTIONS`, so a new action (such as
 * `workflow.script_changed`) does not type-check until it has its words here.
 */
export const AUDIT_ACTION_WORDS: Record<AuditAction, string> = {
  'auth.setup': 'Created the first account',
  'auth.signed_in': 'Signed in',
  'auth.sign_in_failed': 'Sign-in failed',
  'auth.sso_failed': 'Single sign-on failed',
  'auth.signed_out': 'Signed out',
  'auth.password_changed': 'Changed the password',
  'token.created': 'Created an API token',
  'token.revoked': 'Revoked an API token',
  'token.first_used': 'Used an API token for the first time',
  'user.invited': 'Invited a user',
  'user.link_issued': 'Issued a sign-in link',
  'user.role_changed': 'Changed a role',
  'user.disabled': 'Disabled an account',
  'user.enabled': 'Enabled an account',
  'user.invite_used': 'Accepted an invite',
  'user.password_reset': 'Reset the password with a link',
  'user.reset_via_cli': 'Reset from the command line',
  'user.tokens_revoked': "Revoked an account's API tokens",
  'user.identity_linked': 'Linked single sign-on',
  'user.identity_unlinked': 'Removed the single sign-on link',
  'user.created_via_sso': 'Created an account at first sign-in',
  'user.role_synced': 'Set a role from single sign-on groups',
  'user.role_source_changed': 'Changed where a role comes from',
  'workflow.created': 'Created a workflow',
  'workflow.saved': 'Saved a workflow',
  'workflow.duplicated': 'Duplicated a workflow',
  'workflow.renamed': 'Renamed a workflow',
  'workflow.activated': 'Activated a workflow',
  'workflow.deactivated': 'Deactivated a workflow',
  'workflow.deleted': 'Deleted a workflow',
  'workflow.script_changed': 'Changed script code',
  'workflow.scripts_accepted': 'Accepted script code',
  'plugin.installed': 'Installed a plugin',
  'plugin.updated': 'Updated a plugin',
  'plugin.removed': 'Removed a plugin',
  'plugin.enabled': 'Enabled a plugin',
  'plugin.disabled': 'Disabled a plugin',
  'plugin.settings_changed': 'Changed plugin settings',
  'plugin.catalog_added': 'Added a plugin catalog',
  'plugin.catalog_removed': 'Removed a plugin catalog',
  'settings.changed': 'Changed settings',
  'worker.added': 'Added a worker',
  'worker.disabled': 'Disabled a worker',
  'worker.enabled': 'Enabled a worker',
  'worker.removed': 'Removed a worker',
  'library.created': 'Added a library',
  'library.changed': 'Changed a library',
  'library.deleted': 'Deleted a library',
  'job.approved': 'Approved a result',
  'job.rejected': 'Rejected a result',
  'recycle.restored': 'Restored from the recycle folder',
  'recycle.deleted': 'Deleted from the recycle folder',
  'recycle.emptied': 'Emptied the recycle folder',
};

/** The action filter's groups. */
export const AUDIT_AREA_WORDS: Record<AuditArea, string> = {
  auth: 'Sign-in',
  token: 'API tokens',
  user: 'Users',
  workflow: 'Workflows',
  plugin: 'Plugins',
  settings: 'Settings',
  worker: 'Workers',
  library: 'Libraries',
  job: 'Approvals',
  recycle: 'Recycle folder',
};

export const VIA_WORDS: Record<AuditVia, string> = {
  session: 'Web UI',
  api: 'API',
  mcp: 'MCP',
};

/** Who did it: the main line and, for a token or a named failed sign-in, the line under it. */
export function whoText(actor: AuditActor): { name: string; sub: string | null } {
  switch (actor.kind) {
    case 'user':
      return { name: actor.name ?? 'Unknown user', sub: null };
    case 'token':
      return {
        name: actor.tokenName ?? 'A deleted token',
        sub: actor.name === null ? 'API token' : `API token of ${actor.name}`,
      };
    case 'anonymous':
      return { name: 'Not signed in', sub: actor.name === null ? null : `as ${actor.name}` };
    case 'system':
      return { name: 'Transcoda', sub: null };
  }
}

const TARGET_WORDS: Record<string, string> = {
  workflow: 'Workflow',
  plugin: 'Plugin',
  catalog: 'Catalog',
  library: 'Library',
  token: 'Token',
  job: 'File',
  file: 'File',
  user: 'Account',
};

/** What it was done to: "Workflow", "Shrink movies"; null when the entry has no target. */
export function targetText(entry: AuditEntry): { kind: string; name: string } | null {
  const { target } = entry;
  if (target === null) return null;
  return {
    kind: TARGET_WORDS[target.kind] ?? target.kind,
    name: target.name ?? target.id ?? '—',
  };
}

const list = (v: AuditDetailValue | undefined): string =>
  Array.isArray(v) ? v.join(', ') : v === undefined || v === null ? '' : String(v);

const num = (v: AuditDetailValue | undefined): number | null => (typeof v === 'number' ? v : null);

/** A role id as its label ("Editor"); an id the registry doesn't know shows as it is. */
const roleWord = (v: AuditDetailValue | undefined): string | null =>
  typeof v !== 'string' ? null : isRoleId(v) ? ROLES[v].label : v;

/** Why a single sign-on did not work (`SSO_ERROR_CODES`), as the details line says it. */
const SSO_FAILURE_WORDS: Record<string, string> = {
  expired: 'Expired or started in another browser',
  denied: 'Refused at the provider',
  no_account: 'No account is linked',
  disabled: 'The account is disabled',
  provider: 'The provider failed',
  rate_limited: 'Too many attempts',
  taken: 'Linked to another account',
  no_role: 'No group gives a role',
  link_invalid: 'The invite link was not valid',
};

const SOURCE_WORDS: Record<string, string> = {
  manual: 'Set by hand',
  idp: 'From the identity provider',
};

/** The details line under the action: "v4", "Scopes: read, plan", "Fields: apiKey". */
export function detailText(entry: AuditEntry): string | null {
  const d = entry.details;
  switch (entry.action) {
    case 'workflow.created':
    case 'workflow.saved':
    case 'workflow.activated':
    case 'workflow.deactivated':
      return num(d.version) === null ? null : `v${d.version}`;
    case 'workflow.duplicated':
      return num(d.fromVersion) === null ? null : `From v${d.fromVersion}`;
    case 'workflow.renamed':
      return typeof d.from === 'string' ? `Was ${d.from}` : null;
    case 'token.created':
    case 'token.first_used':
      return Array.isArray(d.scopes) ? `Scopes: ${list(d.scopes)}` : null;
    case 'auth.signed_in':
      return d.method === 'oidc'
        ? 'With single sign-on'
        : d.method === 'local'
          ? 'With a password'
          : null;
    case 'auth.sso_failed':
      return typeof d.code === 'string' ? (SSO_FAILURE_WORDS[d.code] ?? d.code) : null;
    case 'user.invited': {
      const role = roleWord(d.role);
      if (role === null) return null;
      return d.method === 'sso' ? `Role: ${role}, single sign-on` : `Role: ${role}`;
    }
    case 'user.created_via_sso': {
      const role = roleWord(d.role);
      return role === null ? null : `Role: ${role}`;
    }
    case 'user.link_issued': {
      const kind =
        d.method === 'sso'
          ? 'Single sign-on'
          : d.kind === 'invite'
            ? 'Invite'
            : d.kind === 'reset'
              ? 'Password reset'
              : null;
      return kind !== null && d.revokeTokens === true ? `${kind}, revokes API tokens` : kind;
    }
    case 'user.role_changed': {
      const from = roleWord(d.from);
      const to = roleWord(d.to);
      return from === null || to === null ? null : `${from} → ${to}`;
    }
    case 'user.role_synced': {
      if (d.reason === 'last_admin') {
        const wanted = roleWord(d.wanted);
        return `Kept Admin: the last admin${wanted === null ? '' : ` (groups say ${wanted})`}`;
      }
      const from = roleWord(d.from);
      const to = roleWord(d.to);
      return from === null || to === null ? null : `${from} → ${to}`;
    }
    case 'user.role_source_changed': {
      const to = typeof d.to === 'string' ? SOURCE_WORDS[d.to] : undefined;
      return to ?? null;
    }
    case 'user.reset_via_cli':
      return d.restoredAdmin === true ? 'Made an admin' : null;
    case 'user.tokens_revoked': {
      const n = num(d.count);
      if (n === null) return null;
      const what = n === 1 ? '1 token' : `${n} tokens`;
      if (d.reason === 'reset_via_cli') return `${what}, from the command line`;
      if (d.reason === 'sso_link') return `${what}, with the single sign-on link`;
      return `${what}, with the password reset`;
    }
    case 'plugin.installed':
      return typeof d.version === 'string' ? `Version ${d.version}` : null;
    case 'plugin.updated':
      return typeof d.version === 'string'
        ? `${typeof d.from === 'string' ? `${d.from} → ` : ''}${d.version}`
        : null;
    case 'plugin.settings_changed':
    case 'library.changed':
      return Array.isArray(d.fields) ? `Changed: ${list(d.fields)}` : null;
    case 'library.created':
    case 'library.deleted':
      return typeof d.path === 'string' ? d.path : null;
    case 'recycle.deleted':
      return num(d.bytes) === null ? null : fmtBytes(num(d.bytes) ?? 0);
    case 'recycle.emptied': {
      const removed = num(d.removed);
      if (removed === null) return null;
      const files = removed === 1 ? '1 file' : `${removed} files`;
      return `${files}, ${fmtBytes(num(d.bytes) ?? 0)}`;
    }
    case 'settings.changed': {
      const keys = Object.keys(d);
      return keys.length === 0
        ? null
        : keys.map((k) => `${k}: ${list(d[k]) || 'none'}`).join(' · ');
    }
    default:
      return null;
  }
}

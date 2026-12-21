import type { Settings, SettingsUpdateInput } from '@transcoda/contract';
import type { Permission } from '@transcoda/shared';
import { readSettings, updateSettings } from '../../settings.ts';
import { recordAudit } from '../audit.ts';
import { os, requireHumanPermission, requirePermission } from '../middleware.ts';

// Changing a setting is a person's job: an API token never updates one, whatever its scopes, and
// nothing here is offered over MCP. Reading needs the `read` scope (a session has every scope).
const requireHumanSession = requireHumanPermission(
  'settings:write',
  'Settings are changed in the UI',
);

export const get = os.settings.get
  .use(requirePermission('read'))
  .handler(({ context }) =>
    forCaller(readSettings(context.deps.settings), context.auth.permissions),
  );

export const update = os.settings.update.use(requireHumanSession).handler(({ input, context }) => {
  const out = forCaller(updateSettings(context.deps.settings, input), context.auth.permissions);
  // Field names and the new values: no setting holds a secret.
  const fields = (Object.keys(input) as (keyof SettingsUpdateInput)[]).sort();
  recordAudit(context, 'settings.changed', {
    details: Object.fromEntries(fields.map((f) => [f, auditValue(input[f])])),
  });
  return out;
});

/**
 * The settings as this caller may see them. The provider's group names in the SSO role map show
 * the directory's structure and which group grants admin, so only a caller who manages users (a
 * session-only permission: never an API token) gets them; everyone else sees which roles are
 * mapped, with each entry's `groups` null.
 */
function forCaller(settings: Settings, permissions: readonly Permission[]): Settings {
  const roleMap = settings.users.sso.roleMap;
  if (roleMap.value === null || permissions.includes('users:manage')) return settings;
  const value = roleMap.value.map((entry) => ({ role: entry.role, groups: null }));
  return {
    ...settings,
    users: { ...settings.users, sso: { ...settings.users.sso, roleMap: { ...roleMap, value } } },
  };
}

/** A setting's new value as an audit detail: arrays of strings stay, anything else is JSON text. */
function auditValue(v: SettingsUpdateInput[keyof SettingsUpdateInput]) {
  if (v === undefined || v === null) return null;
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v;
  return Array.isArray(v) ? v.map(String) : JSON.stringify(v);
}

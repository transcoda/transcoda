import type { SettingsUpdateInput } from '@transcoda/contract';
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
  .handler(({ context }) => readSettings(context.deps.settings));

export const update = os.settings.update.use(requireHumanSession).handler(({ input, context }) => {
  const out = updateSettings(context.deps.settings, input);
  // Field names and the new values: no setting holds a secret.
  const fields = (Object.keys(input) as (keyof SettingsUpdateInput)[]).sort();
  recordAudit(context, 'settings.changed', {
    details: Object.fromEntries(fields.map((f) => [f, auditValue(input[f])])),
  });
  return out;
});

/** A setting's new value as an audit detail: arrays of strings stay, anything else is JSON text. */
function auditValue(v: SettingsUpdateInput[keyof SettingsUpdateInput]) {
  if (v === undefined || v === null) return null;
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v;
  return Array.isArray(v) ? v.map(String) : JSON.stringify(v);
}

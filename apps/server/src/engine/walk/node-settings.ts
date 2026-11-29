// The settings a node's hook runs with: parsed against its schema, so defaults are filled in (a
// linked setting already holds its shared value's copy, see syncLinkedSettings).
import { type AnyNodeDefinition, parseSettings } from '@transcoda/sdk';
import type { JsonValue, NodeInstance } from '@transcoda/shared';
import { isRemoteDefinition } from '../../nodes/remote.ts';
import { migrationPath } from '../../workflows/upgrade.ts';
import { behaviourHoldText } from '../../workflows/validate/validate.ts';

/** The node's settings as its hook gets them; throws `invalid settings: …` when they do not parse. */
export function nodeSettings(def: AnyNodeDefinition, n: NodeInstance): Record<string, JsonValue> {
  // A plugin node pinned to an older version: its settings are not this version's schema, so
  // they go to the host as stored, which migrates and validates them before the hook runs.
  if (isRemoteDefinition(def) && n.typeVersion < def.version) {
    const raw = n.settings;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new Error('invalid settings: not an object');
    }
    // Defence in depth (validation holds these first): a behaviour step is never run unreviewed.
    if (migrationPath(def, n.typeVersion)?.some((st) => st.risk !== 'safe')) {
      throw new Error(behaviourHoldText(n.label ?? def.title));
    }
    return raw;
  }
  const parsed = parseSettings(def, n.settings);
  if (parsed.ok) return parsed.value;
  const first = parsed.issues[0];
  throw new Error(`invalid settings: ${first ? `${first.path}: ${first.message}` : 'unknown'}`);
}

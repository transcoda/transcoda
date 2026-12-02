import type { PluginDetail, PluginSummary, WorkflowRef } from '@transcoda/contract';
import { PLUGIN_NAME_PATTERN, type PluginState } from '@transcoda/shared';
import { TriggerAuthSchema, triggerPath } from './triggers.ts';
import type { Installed, Provenance, WorkflowTypes } from './types.ts';

// What the Plugins page lists: a plugin's summary and detail rows, the workflows that use it, and
// the plugins workflows use that are not installed.

/** What a plugin's rows read beyond its record: the service's view of its process and catalog. */
export interface RowParts {
  status(rec: Installed): {
    state: PluginState;
    stateReason: string | null;
    nextRestartAt: string | null;
  };
  blocked(rec: Installed): { reason: string; url: string | null } | null;
  /** The newer catalog version, null when none. */
  updateOf(name: string): string | null;
  lastTest(name: string): PluginSummary['lastTest'];
  provenance(name: string): Provenance | undefined;
  /** The build's bytes refuted its manifest's declarative claim at a start. */
  refuted(rec: Installed): boolean;
  /** Which node types each workflow uses; null before `start()` or when the lookup fails. */
  workflowIndex(): WorkflowTypes | null;
  /** TRANSCODA_PUBLIC_URL (an origin without a trailing slash), for the triggers' webhook URLs. */
  publicUrl: string | null;
}

export function summaryOf(
  rec: Installed,
  parts: RowParts,
  index = parts.workflowIndex(),
): PluginSummary {
  return {
    name: rec.name,
    version: rec.version,
    enabled: rec.enabled,
    ...parts.status(rec),
    blocked: parts.blocked(rec),
    nodes: rec.nodes.map((n) => n.type),
    hasIntegration: rec.integration !== null,
    updateAvailable: parts.updateOf(rec.name),
    development: rec.dev,
    catalogUrl: rec.catalogUrl,
    installedAt: rec.installedAt,
    updatedAt: rec.updatedAt,
    icon: rec.manifest.icon ?? null,
    network: rec.manifest.network ?? null,
    // Stored only by an install that held it to the catalog and the bytes, and checked against
    // the bytes again at every start (trust/declarative.ts).
    declarative: rec.manifest.declarative === true && !parts.refuted(rec),
    // Stored only when the catalog entry carried the same (installer.ts); information only.
    testedWith: rec.manifest.testedWith ?? null,
    usedBy: usageIn(rec, index),
    lastTest: rec.integration ? parts.lastTest(rec.name) : null,
  };
}

export function detailOf(rec: Installed, parts: RowParts): PluginDetail {
  const i = rec.integration;
  const id = i?.id ?? rec.manifest.integration ?? '';
  const known = parts.provenance(rec.name);
  return {
    ...summaryOf(rec, parts),
    manifest: rec.manifest,
    integration: i
      ? {
          id,
          title: i.title ?? id,
          settingsSchema: i.settingsSchema,
          requires: i.requires ?? null,
          // From the stored manifest only, like the search itself.
          ...(rec.manifest.discovery
            ? { discovery: { setting: rec.manifest.discovery.setting } }
            : {}),
        }
      : null,
    triggers: rec.triggers.map((t) => {
      const path = triggerPath(rec.name, t.id);
      return {
        id: t.id,
        title: t.title,
        description: t.description,
        icon: t.icon,
        path,
        url: parts.publicUrl === null ? null : `${parts.publicUrl}${path}`,
        auth: authOf(t.auth),
      };
    }),
    provenance: {
      sha256: rec.sha256,
      attestation: known?.attestation ?? null,
      coreTested: known?.coreTested ?? [],
      signedBy: rec.signedBy,
      attestedBy: rec.attestedBy ?? null,
    },
  };
}

/** A trigger's auth as the Plugins page shows it; null when core does not know it (never callable). */
function authOf(auth: unknown): PluginDetail['triggers'][number]['auth'] {
  const parsed = TriggerAuthSchema.safeParse(auth);
  if (!parsed.success) return null;
  return 'header' in parsed.data
    ? { kind: 'header', header: parsed.data.header }
    : { kind: 'basic' };
}

export function usageIn(
  rec: Installed,
  index: WorkflowTypes | null,
): Array<WorkflowRef & { active: boolean }> {
  if (index === null || rec.nodes.length === 0) return [];
  const mine = new Set(rec.nodes.map((n) => n.type));
  return index.flatMap(({ workflow, types, activeTypes }) =>
    types.some((t) => mine.has(t))
      ? [{ ...workflow, active: activeTypes.some((t) => mine.has(t)) }]
      : [],
  );
}

/**
 * Plugins that are not installed but whose nodes live workflows use, by the `<plugin>:` prefix
 * of their node types (core's own `core:` aside), with those workflows; by name.
 */
export function missingIn(
  index: WorkflowTypes | null,
  names: () => string[],
): Array<{ name: string; workflows: WorkflowRef[] }> {
  if (index === null) return [];
  const installed = new Set(names());
  const byPlugin = new Map<string, WorkflowRef[]>();
  for (const { workflow, types } of index) {
    const prefixes = new Set(types.map((t) => t.slice(0, t.indexOf(':'))));
    for (const name of prefixes) {
      // A node type's prefix may be no plugin name at all (`0x:y`): it names no plugin to install.
      if (name === 'core' || installed.has(name) || !PLUGIN_NAME_PATTERN.test(name)) continue;
      byPlugin.set(name, [...(byPlugin.get(name) ?? []), workflow]);
    }
  }
  return [...byPlugin]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, workflows]) => ({ name, workflows }));
}

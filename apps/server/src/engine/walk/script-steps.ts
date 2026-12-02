import type { AnyNodeDefinition } from '@transcoda/sdk';
import { type NodeInstance, SCRIPT_TYPE, type ScriptFacts } from '@transcoda/shared';
import type { NodeRegistry } from '../../nodes/registry.ts';
import type { NodeRef } from './types.ts';

/** A node's title as the editor shows it: its label, else its type's title. */
export function title(n: NodeInstance, def: AnyNodeDefinition): string {
  return n.label ?? def.title;
}

/**
 * The path so far, up to (not including) node `id`, as a Script node's `facts.steps` names it:
 * each node, its title and the output it took.
 */
export function stepsBefore(
  steps: readonly NodeRef[],
  id: string,
  registry: NodeRegistry,
): ScriptFacts['steps'] {
  const at = steps.findLastIndex((r) => r.nodeId === id);
  return steps.slice(0, at < 0 ? steps.length : at).map((r) => {
    const n = r.graph.nodes.find((x) => x.id === r.nodeId);
    const def = n ? registry.get(n.type)?.def : undefined;
    return { node: r.nodeId, title: n && def ? title(n, def) : r.nodeId, output: r.port };
  });
}

/** Who writes a node's trace text: a Script node's code, else the node's own source. */
export function traceSource(
  n: NodeInstance,
  kind: 'core' | 'plugin',
): 'core' | 'plugin' | 'script' {
  return n.type === SCRIPT_TYPE ? 'script' : kind;
}

/** What a Script node's hook context adds (`scriptSteps`, nodes/core/script.ts); {} for others. */
export function scriptContext(
  n: NodeInstance,
  steps: readonly NodeRef[],
  registry: NodeRegistry,
): { scriptSteps?: () => ScriptFacts['steps'] } {
  return n.type === SCRIPT_TYPE ? { scriptSteps: () => stepsBefore(steps, n.id, registry) } : {};
}

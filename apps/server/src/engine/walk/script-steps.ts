import type { AnyNodeDefinition, DataValue } from '@transcoda/sdk';
import {
  type JsonValue,
  type NodeInstance,
  parseScriptHeader,
  SCRIPT_TYPE,
  type ScriptFacts,
  scriptTextOf,
} from '@transcoda/shared';
import type { NodeRegistry } from '../../nodes/registry.ts';
import type { DataMemo, NodeRef } from './types.ts';

/** A node's title as the editor shows it: its label, else its type's title. */
export function title(n: NodeInstance, def: AnyNodeDefinition): string {
  return n.label ?? def.title;
}

/** The memo key of a node's data outputs: its workflow path and id. */
export function dataKey(workflowPath: string[], nodeId: string): string {
  return `${workflowPath.join('/')}/${nodeId}`;
}

/**
 * The values a Script node put out, by value port id, from its decide entry's findings (checked
 * against its header by the node, nodes/core/script.ts). A value it did not give (it left by
 * Error) is 'unknown'; a nullable value it left out is null.
 */
export function scriptValuePorts(
  n: NodeInstance,
  findings: Record<string, JsonValue> | undefined,
): Record<string, DataValue> {
  const got = findings?.values;
  const values = got !== null && typeof got === 'object' && !Array.isArray(got) ? got : null;
  const out: Record<string, DataValue> = {};
  for (const v of parseScriptHeader(scriptTextOf(n.settings)).values) {
    out[v.id] = values && Object.hasOwn(values, v.id) ? (values[v.id] as JsonValue) : 'unknown';
  }
  return out;
}

/**
 * After a Script node decided: its values into the memo under its key, so a later node's data
 * input reads them as it reads a data node's memoised outputs (walk.ts `dataFor`). Validation keeps
 * their readers after the node (SCRIPT_VALUE_BEFORE); before it, or off its path, they read
 * 'unknown'. Nothing for any other node.
 */
export function keepScriptValues(
  memo: DataMemo,
  path: string[],
  n: NodeInstance,
  findings: Record<string, JsonValue> | undefined,
): void {
  if (n.type === SCRIPT_TYPE) memo.set(dataKey(path, n.id), scriptValuePorts(n, findings));
}

/**
 * The path so far, up to (not including) node `id`, as a Script node's `facts.steps` names it:
 * each node, its title and the output it took; a Script node's values too.
 */
export function stepsBefore(
  steps: readonly NodeRef[],
  id: string,
  registry: NodeRegistry,
  memo: DataMemo,
): ScriptFacts['steps'] {
  const at = steps.findLastIndex((r) => r.nodeId === id);
  return steps.slice(0, at < 0 ? steps.length : at).map((r) => {
    const n = r.graph.nodes.find((x) => x.id === r.nodeId);
    const def = n ? registry.get(n.type)?.def : undefined;
    const step: ScriptFacts['steps'][number] = {
      node: r.nodeId,
      title: n && def ? title(n, def) : r.nodeId,
      output: r.port,
    };
    const got = n?.type === SCRIPT_TYPE ? memo.get(dataKey(r.workflowPath, r.nodeId)) : undefined;
    // 'unknown' where it gave none (it left by Error), as a data input reads it.
    if (got && Object.keys(got).length > 0) step.values = { ...got } as Record<string, JsonValue>;
    return step;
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
  memo: DataMemo,
): { scriptSteps?: () => ScriptFacts['steps'] } {
  return n.type === SCRIPT_TYPE
    ? { scriptSteps: () => stepsBefore(steps, n.id, registry, memo) }
    : {};
}

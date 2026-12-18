import {
  type Edge,
  type Issue,
  type NodeInstance,
  nodeOutputsOf,
  parseScriptHeader,
  SCRIPT_TYPE,
  SUBWORKFLOW_START_TYPE,
  scriptParamValue,
  type WorkflowGraph,
} from '@transcoda/shared';
import { defOf, error, title } from './issues.ts';
import type { NodeState } from './types.ts';

// The Script node's own checks (docs/script-node.md): code to run, a header that declares at least
// one output or value, parameter values of the declared types, code that never follows a shared
// value (a script changes only through its own node, where the save gate sees it), and values read
// only by steps the file reaches through the Script node.

export function checkScripts(
  graph: WorkflowGraph,
  states: Map<string, NodeState>,
  issues: Issue[],
): void {
  for (const n of graph.nodes) {
    if (n.type !== SCRIPT_TYPE) continue;
    const state = states.get(n.id);
    if (state?.status !== 'current' || state.settings === null) continue;
    const name = title(n, state.def);
    const at = (settingPath: string) => ({ nodeId: n.id, settingPath });
    if (n.links?.script !== undefined) {
      issues.push(
        error('INVALID_SETTINGS', `${name}: a script cannot follow a shared value`, at('script')),
      );
    }
    const script = state.settings.script;
    if (typeof script !== 'string' || script.trim() === '') {
      issues.push(error('INVALID_SETTINGS', `${name}: write the script`, at('script')));
      continue;
    }
    const header = parseScriptHeader(script);
    for (const problem of header.problems) {
      issues.push(error('INVALID_SETTINGS', `${name}: ${problem}`, at('script')));
    }
    const values = state.settings.params;
    const params =
      values !== null && typeof values === 'object' && !Array.isArray(values) ? values : {};
    for (const p of header.params) {
      const v = scriptParamValue(p, params[p.id]);
      if (!v.ok)
        issues.push(error('INVALID_SETTINGS', `${name}: ${v.message}`, at(`params.${p.id}`)));
    }
  }
}

/** Every node reachable from `start` along `next`, `start` included, never entering `avoid`. */
function reach(start: string, next: Map<string, string[]>, avoid: string | null): Set<string> {
  const seen = new Set<string>([start]);
  const work = [start];
  for (let id = work.pop(); id !== undefined; id = work.pop()) {
    for (const to of next.get(id) ?? []) {
      if (seen.has(to) || to === avoid) continue;
      seen.add(to);
      work.push(to);
    }
  }
  return seen;
}

/**
 * SCRIPT_VALUE_BEFORE: a Script node's value is set when the file passes the node, so a step reads
 * it only where every way the file can reach that step goes through the Script node first. A
 * reader before it, beside it or on a path around it would read 'unknown' (walk.ts). Followed file
 * edges only; a graph without its one trigger (or start) has its own error and is not checked.
 */
export function checkScriptValueEdges(
  graph: WorkflowGraph,
  states: Map<string, NodeState>,
  edges: Edge[],
  issues: Issue[],
): void {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const portType = (n: NodeInstance, port: string): string | undefined => {
    const def = defOf(states.get(n.id));
    return def
      ? nodeOutputsOf(n.type, def.outputs, n.settings).find((p) => p.id === port)?.type
      : undefined;
  };
  const reads = edges.filter((e) => {
    const from = byId.get(e.from.node);
    return from?.type === SCRIPT_TYPE && portType(from, e.from.port)?.startsWith('data:') === true;
  });
  if (reads.length === 0) return;
  const roots = graph.nodes.filter((n) =>
    graph.kind === 'workflow'
      ? defOf(states.get(n.id))?.kind === 'trigger'
      : n.type === SUBWORKFLOW_START_TYPE,
  );
  const root = roots.length === 1 ? roots[0] : undefined;
  if (!root) return;
  const next = new Map<string, string[]>();
  for (const e of edges) {
    const from = byId.get(e.from.node);
    if (!from || portType(from, e.from.port) !== 'file') continue;
    next.set(e.from.node, [...(next.get(e.from.node) ?? []), e.to.node]);
  }
  for (const e of reads) {
    const script = byId.get(e.from.node) as NodeInstance;
    const reader = byId.get(e.to.node);
    if (!reader) continue;
    const after = reach(script.id, next, null);
    const around = reach(root.id, next, script.id);
    if (after.has(reader.id) && reader.id !== script.id && !around.has(reader.id)) continue;
    const scriptName = title(script, defOf(states.get(script.id)));
    const readerName = title(reader, defOf(states.get(reader.id)));
    issues.push(
      error(
        'SCRIPT_VALUE_BEFORE',
        `${readerName} reads a value of ${scriptName}, but the file can reach ${readerName} without passing ${scriptName} first; connect it after ${scriptName}`,
        { edgeId: e.id, nodeId: reader.id },
      ),
    );
  }
}

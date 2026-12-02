import {
  type Issue,
  parseScriptHeader,
  SCRIPT_TYPE,
  scriptParamValue,
  type WorkflowGraph,
} from '@transcoda/shared';
import { error, title } from './issues.ts';
import type { NodeState } from './types.ts';

// The Script node's own checks (docs/script-node.md): code to run, a header that declares at least
// one output, parameter values of the declared types, and code that never follows a shared value
// (a script changes only through its own node, where the save gate sees it).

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

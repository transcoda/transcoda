import { createHash } from 'node:crypto';
import { SCRIPT_TYPE, scriptsOf, type WorkflowGraph } from '@transcoda/shared';
import type { Database } from '../db/open.ts';
import { acceptedScripts } from '../db/repos/scripts.ts';
import { runSettings } from './graph-facts.ts';

// Script node code that needs an admin's acceptance before a workflow can be activated
// (docs/script-node.md, "Import"). Code is accepted by the SHA-256 of its exact text, so the same
// code accepted once is accepted wherever it appears; a change of one byte needs accepting again.

/** The key code is accepted under. */
export function scriptHash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** One Script node's code in a workflow version, as the acceptance dialog shows it. */
export interface ScriptRef {
  workflowId: string;
  workflowName: string;
  version: number;
  nodeId: string;
  title: string;
  script: string;
}

/** Reads a pinned sub-workflow version (`WorkflowService.resolvePinnedChild`). */
export type ResolveChild = (
  id: string,
  version: number,
) => { name: string; graph: WorkflowGraph } | null;

/**
 * Every Script node's code in `top` and the sub-workflow versions it pins, deepest included, each
 * workflow version once (a reference cycle stops where it closes). Nodes without code are left out.
 */
export function scriptsIn(
  top: { id: string; name: string; version: number; graph: WorkflowGraph },
  resolve: ResolveChild,
): ScriptRef[] {
  const out: ScriptRef[] = [];
  const seen = new Set<string>();
  const visit = (id: string, name: string, version: number, graph: WorkflowGraph) => {
    const key = `${id}@${version}`;
    if (seen.has(key)) return;
    seen.add(key);
    const texts = scriptsOf(graph);
    for (const n of graph.nodes) {
      const script = n.type === SCRIPT_TYPE ? (texts.get(n.id) ?? '') : '';
      if (script !== '') {
        out.push({
          workflowId: id,
          workflowName: name,
          version,
          nodeId: n.id,
          title: n.label ?? 'Script',
          script,
        });
      }
      const run = runSettings(n);
      if (run?.subworkflowId) {
        const child = resolve(run.subworkflowId, run.version);
        if (child) visit(run.subworkflowId, child.name, run.version, child.graph);
      }
    }
  };
  visit(top.id, top.name, top.version, top.graph);
  return out;
}

/** The scripts among `refs` whose code no admin has accepted. */
export function unaccepted(db: Database, refs: readonly ScriptRef[]): ScriptRef[] {
  const ok = acceptedScripts(
    db,
    refs.map((r) => scriptHash(r.script)),
  );
  return refs.filter((r) => !ok.has(scriptHash(r.script)));
}

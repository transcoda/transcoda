// Plugin finish steps with outputs on a job's trace (SDK 1.6.0), pure: the output such a step's
// answer took, and the finish steps behind the outputs it did not take. The engine takes those
// steps off the walk once the step answers (docs/dev/engine.md, "Plugin finish steps with
// outputs"), so off the walk of a settled job means not taken.
import type { WalkStep } from '@transcoda/contract';
import type { NodeInstance, TraceEntry, WorkflowGraph } from '@transcoda/shared';
import type { Catalog } from '../../hooks/use-catalog.ts';
import { shownOutputs } from '../model/hidden-ports.ts';

type Children = ReadonlyMap<string, WorkflowGraph | null | undefined>;

/** Why a finish step did not run: the step whose other output it sits behind, and what it took. */
export interface SkippedBy {
  title: string;
  /** The label of the output it took; null when it took none (it failed without naming one). */
  output: string | null;
}

const keyOf = (path: readonly string[], nodeId: string) => `${path.join('/')}#${nodeId}`;

function graphAt(path: readonly string[], graph: WorkflowGraph, children: Children) {
  return path.length === 0 ? graph : (children.get(path.join('/')) ?? undefined);
}

/** The file outputs a running plugin finish step picks from; null when it is not such a step. */
export function branchOutputsOf(
  node: NodeInstance | undefined,
  catalog: Catalog | null,
): { id: string; label: string }[] | null {
  const def = node ? catalog?.byType.get(node.type) : undefined;
  if (!node || !def || def.kind !== 'finish' || def.source.kind !== 'plugin') return null;
  if (node.bypassed === true) return null;
  const outputs = shownOutputs(def, node).filter((p) => p.type === 'file');
  return outputs.length > 1 ? outputs : null;
}

/**
 * The output label a plugin finish step with outputs took, on its own answer (the plugin's finish
 * entry with a port); null on any other entry.
 */
export function tookOf(
  e: TraceEntry,
  node: NodeInstance | undefined,
  catalog: Catalog | null,
): string | null {
  if (e.phase !== 'finish' || e.source !== 'plugin' || e.port === null) return null;
  const outputs = branchOutputsOf(node, catalog);
  return outputs?.find((p) => p.id === e.port)?.label ?? null;
}

/**
 * The finish steps (by `<path>#<node>`) behind the outputs a plugin finish step on the walk did
 * not take, once it answered: each with that step's title and the output it took. A step that
 * is on the walk anyway (behind the output taken too) is left out.
 */
export function skippedByBranches(
  trace: readonly TraceEntry[],
  graph: WorkflowGraph,
  children: Children,
  catalog: Catalog | null,
  steps: readonly WalkStep[],
): Map<string, SkippedBy> {
  const onWalk = new Set(steps.map((s) => keyOf(s.workflowPath, s.nodeId)));
  const out = new Map<string, SkippedBy>();
  for (const s of steps) {
    const level = graphAt(s.workflowPath, graph, children);
    const node = level?.nodes.find((n) => n.id === s.nodeId);
    const outputs = branchOutputsOf(node, catalog);
    if (!level || !node || !outputs) continue;
    // Answered: the plugin's own entry after the walk's planned one.
    const own = trace.filter(
      (e) =>
        e.nodeId === s.nodeId &&
        e.phase === 'finish' &&
        e.source === 'plugin' &&
        e.workflowPath.join('/') === s.workflowPath.join('/'),
    );
    if (own.length < 2) continue;
    const why: SkippedBy = {
      title: node.label ?? catalog?.byType.get(node.type)?.title ?? node.id,
      output: outputs.find((p) => p.id === s.port)?.label ?? null,
    };
    const queue = level.edges
      .filter((e) => e.from.node === node.id && e.from.port !== s.port)
      .map((e) => e.to.node);
    const seen = new Set<string>();
    for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
      if (seen.has(id)) continue;
      seen.add(id);
      const key = keyOf(s.workflowPath, id);
      if (onWalk.has(key)) continue;
      if (!out.has(key)) out.set(key, why);
      for (const e of level.edges) if (e.from.node === id) queue.push(e.to.node);
    }
  }
  return out;
}

/**
 * When a finish step behind a plugin finish step's outputs runs, while that is still open: "Rescan
 * library takes “Not listed”" (alternatives joined by "or", takes by "and"). Takes already made
 * drop out; an alternative that needs another output than one taken drops too. Null when the step
 * runs whatever is picked, or every step it waits on has picked (a dry run never picks).
 */
export function runsIfOf(
  step: WalkStep,
  graph: WorkflowGraph,
  children: Children,
  catalog: Catalog | null,
  steps: readonly WalkStep[],
): string | null {
  if (!step.when || step.when.some((alt) => alt.length === 0)) return null;
  const picked = new Map(steps.map((s) => [keyOf(s.workflowPath, s.nodeId), s.port]));
  const words = (t: { workflowPath: string[]; nodeId: string; port: string }) => {
    const node = graphAt(t.workflowPath, graph, children)?.nodes.find((n) => n.id === t.nodeId);
    const title = node?.label ?? (node && catalog?.byType.get(node.type)?.title) ?? t.nodeId;
    const label = branchOutputsOf(node, catalog)?.find((p) => p.id === t.port)?.label ?? t.port;
    return `${title} takes “${label}”`;
  };
  const open: string[] = [];
  for (const alt of step.when) {
    const ports = alt.map((t) => picked.get(keyOf(t.workflowPath, t.nodeId)) ?? null);
    if (alt.some((t, i) => ports[i] !== null && ports[i] !== t.port)) continue;
    const left = alt.filter((_, i) => ports[i] === null);
    if (left.length === 0) return null;
    open.push(left.map(words).join(' and '));
  }
  return open.length > 0 ? open.join(', or ') : null;
}

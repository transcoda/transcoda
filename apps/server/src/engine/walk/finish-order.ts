// The order a set of finish steps runs in (the connections of one output and what follows them),
// and, behind a plugin finish step with outputs, when each step runs (`NodeRef.when`).
import type { AnyNodeDefinition } from '@transcoda/sdk';
import {
  ALWAYS,
  type BranchGuard,
  type Edge,
  FINISH_PHASES,
  finishPhaseRank,
  guardAnd,
  guardOr,
  isAlways,
  type NodeInstance,
  nodeOutputsOf,
  portShown,
  type WorkflowGraph,
} from '@transcoda/shared';
import type { NodeRef } from './types.ts';

/** The node's file outputs its settings show; the walk never follows a hidden one. */
export function fileOutputs(def: AnyNodeDefinition, n: NodeInstance): string[] {
  return nodeOutputsOf(n.type, def.outputs, n.settings)
    .filter((p) => p.type === 'file' && portShown(p, n.settings))
    .map((p) => p.id);
}

/**
 * The outputs a running plugin finish step picks from when it runs (SDK 1.6.0): two or more file
 * outputs. Null for any other node: a bypassed one passes the file on its first output, and a
 * finish step with one output leads on whatever it answers.
 */
export function branchOutputs(
  def: AnyNodeDefinition,
  n: NodeInstance,
  plugin: boolean,
): string[] | null {
  if (!plugin || def.kind !== 'finish' || n.bypassed === true) return null;
  const outputs = fileOutputs(def, n);
  return outputs.length > 1 ? outputs : null;
}

export interface FinishOrderDeps {
  /** The node's definition; fails the walk for an unknown or unavailable node. */
  def(n: NodeInstance): AnyNodeDefinition;
  /** Whether the node comes from a plugin (only a plugin finish step branches). */
  plugin(n: NodeInstance): boolean;
  /** Fails the walk at node `id`. */
  fail(id: string, reason: string): never;
}

/**
 * The finish nodes reachable from `starts` (the connections of one output), in the order they
 * run: as if chained in finish-phase order (render → gate → write → library manager → media
 * server → notify). A node runs after the finish nodes wired before it; among the nodes free to
 * run, the lower phase goes first, then the one further left on the canvas (`position.x`), then
 * the higher one (`position.y`), then the one earlier in `graph.nodes`. A node follows the output
 * a file leaves it by (a gate: `pass`; bypassed: its first), and a plugin finish step with
 * outputs every one of them: its ref leaves by no port (it picks when it runs), and the steps
 * behind it carry `when`, the outputs that must be taken for them to run. `startGuard` is the
 * guard of a step `starts` leads into (always, unless `starts` leave a branching step).
 * `bad(n, first)` fails the walk at a node that is not a finish node (`first`: one of `starts`).
 */
export function finishOrder(
  deps: FinishOrderDeps,
  graph: WorkflowGraph,
  path: string[],
  starts: Edge[],
  seen: ReadonlySet<string>,
  bad: (n: NodeInstance, first: boolean) => never,
  startGuard: (e: Edge) => BranchGuard = () => ALWAYS,
): NodeRef[] {
  const index = new Map(graph.nodes.map((n, i) => [n.id, i]));
  const found = new Map<
    string,
    { order: number[]; port: string | null; branches: boolean; next: Edge[] }
  >();
  const into = new Map<string, number>();
  const guard = new Map<string, BranchGuard>();
  const reach = (id: string, g: BranchGuard) => guard.set(id, guardOr(guard.get(id) ?? [], g));
  const work = starts.map((e) => ({ id: e.to.node, first: true }));
  for (const s of starts) {
    into.set(s.to.node, 0);
    reach(s.to.node, startGuard(s));
  }
  for (let item = work.shift(); item !== undefined; item = work.shift()) {
    const { id, first } = item;
    if (found.has(id)) continue;
    const n = graph.nodes.find((x) => x.id === id);
    if (!n) return deps.fail(id, `node ${id} is missing`);
    if (seen.has(id)) deps.fail(id, 'the workflow has a cycle');
    const def = deps.def(n);
    if (def.kind !== 'finish') bad(n, first);
    // A finish node without a phase (none in core or a plugin) runs last.
    const rank = def.finishPhase ? finishPhaseRank(def.finishPhase) : FINISH_PHASES.length;
    const branches = branchOutputs(def, n, deps.plugin(n));
    const ports = branches ?? fileOutputs(def, n).slice(0, 1);
    const { x, y } = n.position;
    const next = graph.edges.filter((e) => e.from.node === id && ports.includes(e.from.port));
    found.set(id, {
      order: [rank, x, y, index.get(id) ?? 0],
      port: branches ? null : (ports[0] ?? null),
      branches: branches !== null,
      next,
    });
    for (const e of next) {
      into.set(e.to.node, (into.get(e.to.node) ?? 0) + 1);
      work.push({ id: e.to.node, first: false });
    }
  }
  const refs: NodeRef[] = [];
  const ready = [...found.keys()].filter((id) => (into.get(id) ?? 0) === 0);
  const order = (id: string) => (found.get(id) as { order: number[] }).order;
  const before = (a: string, b: string) => {
    const [oa, ob] = [order(a), order(b)];
    for (const [i, v] of oa.entries()) if (v !== ob[i]) return v - (ob[i] as number);
    return 0;
  };
  while (ready.length > 0) {
    ready.sort(before);
    const id = ready.shift() as string;
    const { port, branches, next } = found.get(id) as NonNullable<ReturnType<typeof found.get>>;
    // Every step wired before this one is placed by now, so its guard is complete.
    const own = guard.get(id) ?? ALWAYS;
    refs.push({
      nodeId: id,
      workflowPath: [...path],
      graph,
      port,
      ...(isAlways(own) ? {} : { when: own }),
    });
    for (const e of next) {
      reach(
        e.to.node,
        branches ? guardAnd(own, { workflowPath: [...path], nodeId: id, port: e.from.port }) : own,
      );
      const left = (into.get(e.to.node) ?? 0) - 1;
      into.set(e.to.node, left);
      if (left === 0) ready.push(e.to.node);
    }
  }
  if (refs.length < found.size) {
    const stuck = [...found.keys()].find((id) => !refs.some((r) => r.nodeId === id)) as string;
    deps.fail(stuck, 'the workflow has a cycle');
  }
  return refs;
}

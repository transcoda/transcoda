// Stepping through a job's walk node by node, pure. Each stop is one step of the walk
// (`JobDetail.path`) but a sub-workflow's Start and End, which say nothing. What a stop shows comes
// from the recorded trace only: the node the file came from and the output it left by, the values
// on the data edges into the node, the node's own entry (the output it took, its reason and
// findings, what it changed) and the node the file went on to.
import type { WalkStep } from '@transcoda/contract';
import {
  SUBWORKFLOW_END_TYPE,
  SUBWORKFLOW_START_TYPE,
  TRACE_NOT_RUN,
  type TraceChanges,
  type TraceEntry,
  type WorkflowGraph,
} from '@transcoda/shared';
import type { Catalog } from '../../hooks/use-catalog.ts';
import { type CurrentNode, findingText, nodeTitle, pathKey, runTitle } from './trace-overlay.ts';

type Children = ReadonlyMap<string, WorkflowGraph | null | undefined>;

/** One stop of the walk: the node, and its place in `JobDetail.path`. */
export interface WalkStop {
  ref: CurrentNode;
  /** The index of the step in the walk. */
  at: number;
}

/** A node the file passed, with the output it left by toward the stop. */
export interface WalkNeighbor {
  title: string;
  /** The output's label ("Yes", "file"); null when the walk records none. */
  port: string | null;
}

/** A value that reached the node over a data edge. */
export interface DataInput {
  /** The input's label on the node. */
  input: string;
  /** The data node it came from. */
  from: string;
  /** The value as text; null when the data node was not evaluated. */
  value: string | null;
}

export interface StopView {
  title: string;
  kind: string | null;
  /** Inside a sub-workflow: the Run node's title; null at the top level. */
  within: string | null;
  /** Where the file came from; null for the first node of the walk. */
  from: WalkNeighbor | null;
  data: DataInput[];
  /** The output the file left by (its label); null when the walk records none. */
  took: string | null;
  /** The node's own trace entry; null when the trace has none for it. */
  reason: string | null;
  /**
   * Why the node never ran although it is on the walk (the job stopped before it, behind an
   * Approval's Waiting); null when it ran or the trace does not say.
   */
  notRun: string | null;
  findings: { key: string; value: string }[];
  changes: TraceChanges | null;
  /** Where the file went next; null when the walk ends here. */
  to: { title: string } | null;
  attempt: number;
  /** The node ran in an earlier attempt too. */
  retried: boolean;
  plugin: boolean;
}

function samePath(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

function graphAt(path: readonly string[], graph: WorkflowGraph, children: Children) {
  return path.length === 0 ? graph : (children.get(pathKey(path)) ?? undefined);
}

const SILENT: ReadonlySet<string> = new Set([SUBWORKFLOW_START_TYPE, SUBWORKFLOW_END_TYPE]);

/** A sub-workflow's Start or End: by its type, or (graph not loaded) by its trace entry. */
function isSilent(step: WalkStep, graph: WorkflowGraph, children: Children, trace: TraceEntry[]) {
  if (step.workflowPath.length === 0) return false;
  const node = graphAt(step.workflowPath, graph, children)?.nodes.find((n) => n.id === step.nodeId);
  if (node) return SILENT.has(node.type);
  return trace.some(
    (e) =>
      e.nodeId === step.nodeId &&
      samePath(e.workflowPath, step.workflowPath) &&
      e.phase === 'pass' &&
      (e.reason === 'start' || e.reason === 'returns'),
  );
}

/** The walk's stops, in walk order: every step but a sub-workflow's Start and End. */
export function walkStops(
  steps: readonly WalkStep[],
  graph: WorkflowGraph,
  children: Children,
  trace: TraceEntry[],
): WalkStop[] {
  return steps.flatMap((s, at) =>
    isSilent(s, graph, children, trace)
      ? []
      : [{ ref: { workflowPath: [...s.workflowPath], nodeId: s.nodeId }, at }],
  );
}

/** The stop that shows `ref`: `prefer` when it is that node, else its first stop; -1 for none. */
export function stopOf(stops: readonly WalkStop[], ref: CurrentNode | null, prefer = -1): number {
  if (!ref) return -1;
  const is = (s: WalkStop | undefined) =>
    s !== undefined &&
    s.ref.nodeId === ref.nodeId &&
    samePath(s.ref.workflowPath, ref.workflowPath);
  if (is(stops[prefer])) return prefer;
  return stops.findIndex(is);
}

/** The label of output `port` of the node, else the port's id. */
function outputLabel(
  ref: CurrentNode,
  port: string | null,
  graph: WorkflowGraph,
  children: Children,
  catalog: Catalog | null,
): string | null {
  if (port === null) return null;
  const node = graphAt(ref.workflowPath, graph, children)?.nodes.find((n) => n.id === ref.nodeId);
  const def = node ? catalog?.byType.get(node.type) : undefined;
  return def?.outputs.find((p) => p.id === port)?.label ?? port;
}

/**
 * The node's entry for this step: its latest attempt; in it the last `failed:` entry, else one that
 * says it never ran, else the last entry that left by the step's port (an Approval on the walk
 * twice), else its last entry.
 */
function entryFor(trace: TraceEntry[], ref: CurrentNode, port: string | null) {
  const all = trace.filter(
    (e) => e.nodeId === ref.nodeId && samePath(e.workflowPath, ref.workflowPath),
  );
  if (all.length === 0) return { entry: null, retried: false };
  const attempt = Math.max(...all.map((e) => e.attempt));
  const latest = all.filter((e) => e.attempt === attempt).sort((a, b) => a.seq - b.seq);
  const entry =
    latest.filter((e) => e.reason.startsWith('failed:')).at(-1) ??
    latest.filter((e) => e.reason.startsWith(TRACE_NOT_RUN)).at(-1) ??
    latest.filter((e) => port !== null && e.port === port).at(-1) ??
    latest.at(-1) ??
    null;
  return { entry, retried: all.some((e) => e.attempt < attempt) };
}

/** The next step at the same level after `i`, or -1. */
function nextAtLevel(steps: readonly WalkStep[], i: number): number {
  const path = steps[i]?.workflowPath ?? [];
  for (let k = i + 1; k < steps.length; k++) {
    const s = steps[k] as WalkStep;
    if (samePath(s.workflowPath, path)) return k;
    if (s.workflowPath.length < path.length) return -1;
  }
  return -1;
}

/** The step before `i` at the same level, or -1. */
function prevAtLevel(steps: readonly WalkStep[], i: number): number {
  const path = steps[i]?.workflowPath ?? [];
  for (let k = i - 1; k >= 0; k--) {
    const s = steps[k] as WalkStep;
    if (samePath(s.workflowPath, path)) return k;
    if (s.workflowPath.length < path.length) return -1;
  }
  return -1;
}

/**
 * The port a step left its level by: its own, or, for a Run node with its sub-workflow on the walk
 * after it, the port its End left by.
 */
function leftBy(steps: readonly WalkStep[], i: number): string | null {
  const next = nextAtLevel(steps, i);
  const last = next > i + 1 ? steps[next - 1] : undefined;
  return last ? last.port : (steps[i]?.port ?? null);
}

/** What one stop shows, from the trace and the walk. */
export function stopView(
  stop: WalkStop,
  steps: readonly WalkStep[],
  trace: TraceEntry[],
  graph: WorkflowGraph,
  children: Children,
  catalog: Catalog | null,
  names: ReadonlyMap<string, string>,
): StopView {
  const { ref, at } = stop;
  const path = ref.workflowPath;
  const level = graphAt(path, graph, children);
  const node = level?.nodes.find((n) => n.id === ref.nodeId);
  const def = node ? catalog?.byType.get(node.type) : undefined;
  const title = (r: CurrentNode) => nodeTitle(r, graph, children, catalog);
  const within = path.length > 0 ? runTitle(path, graph, children, catalog, names) : null;
  const silentTitle = (s: WalkStep) => {
    const n = graphAt(s.workflowPath, graph, children)?.nodes.find((x) => x.id === s.nodeId);
    if (n?.type === SUBWORKFLOW_START_TYPE) return `Start of ${within ?? ''}`;
    if (n?.type === SUBWORKFLOW_END_TYPE) return `End of ${within ?? ''}`;
    return title(s);
  };

  const p = prevAtLevel(steps, at);
  const prev = steps[p];
  const from: WalkNeighbor | null = prev
    ? {
        title: silentTitle(prev),
        port: outputLabel(prev, leftBy(steps, p), graph, children, catalog),
      }
    : null;
  const n = nextAtLevel(steps, at);
  const next = steps[n];
  const to = next ? { title: silentTitle(next) } : null;

  const step = steps[at];
  const port = step ? leftBy(steps, at) : null;
  const { entry, retried } = entryFor(trace, ref, step?.port ?? null);

  const data: DataInput[] = (level?.edges ?? [])
    .filter((e) => e.to.node === ref.nodeId)
    .flatMap((e) => {
      const source = level?.nodes.find((x) => x.id === e.from.node);
      const sourceDef = source ? catalog?.byType.get(source.type) : undefined;
      const sourceRef = { workflowPath: path, nodeId: e.from.node };
      const { entry: got } = entryFor(trace, sourceRef, null);
      const isData = got?.phase === 'data' || sourceDef?.kind === 'data';
      if (!isData) return [];
      const v = got?.phase === 'data' ? got.findings[e.from.port] : undefined;
      return [
        {
          input: def?.inputs.find((i) => i.id === e.to.port)?.label ?? e.to.port,
          from: title(sourceRef),
          value: v === undefined ? null : findingText(v),
        },
      ];
    });

  const notRun = entry?.reason.startsWith(TRACE_NOT_RUN)
    ? entry.reason.slice(TRACE_NOT_RUN.length).trim()
    : null;
  return {
    title: title(ref),
    kind: def?.kind ?? null,
    within,
    from,
    data,
    took:
      notRun === null
        ? outputLabel(ref, port ?? entry?.port ?? null, graph, children, catalog)
        : null,
    reason: entry?.reason ?? null,
    notRun,
    findings: Object.entries(entry?.findings ?? {}).map(([key, v]) => ({
      key,
      value: findingText(v),
    })),
    changes: entry?.changes ?? null,
    to,
    attempt: entry?.attempt ?? 1,
    retried,
    plugin: entry?.source === 'plugin',
  };
}

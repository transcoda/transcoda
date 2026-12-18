import type { WorkflowRef, WorkflowSummary } from '@transcoda/contract';
import {
  type Issue,
  RUN_SUBWORKFLOW_TYPE,
  type RunSubworkflowSettings,
  RunSubworkflowSettingsSchema,
  type WorkflowGraph,
} from '@transcoda/shared';

// Small helpers of the workflow service: facts it reads off a stored graph, and plain utilities.

/** A Run sub-workflow node's settings; null for another node or settings that do not parse. */
export function runSettings(n: WorkflowGraph['nodes'][number]): RunSubworkflowSettings | null {
  if (n.type !== RUN_SUBWORKFLOW_TYPE) return null;
  const parsed = RunSubworkflowSettingsSchema.safeParse(n.settings);
  return parsed.success ? parsed.data : null;
}

/** The issue of a version whose stored graph could not be read. */
export function corruptIssue(workflowId: string, version: number): Issue {
  return {
    severity: 'error',
    code: 'CORRUPT_GRAPH',
    message: `The stored graph of ${workflowId} version ${version} could not be read`,
  };
}

const TRIGGERS: Record<string, NonNullable<WorkflowSummary['trigger']>> = {
  'core:input-library': 'library',
  'core:input-webhook': 'webhook',
  'core:input-manual': 'manual',
};

/** The graph's trigger, the first in node order (validation reports more than one). */
export function triggerOf(graph: WorkflowGraph): WorkflowSummary['trigger'] {
  for (const n of graph.nodes) {
    const t = TRIGGERS[n.type];
    if (t) return t;
  }
  return null;
}

/** better-sqlite3's error for a UNIQUE index violation. */
export function isUniqueViolation(err: unknown): boolean {
  return (
    err instanceof Error && (err as Error & { code?: unknown }).code === 'SQLITE_CONSTRAINT_UNIQUE'
  );
}

/** An error's message, or the thrown value as text. */
export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** A deep copy of plain data, frozen at every level. */
export function deepFreeze<T>(value: T): T {
  const copy = structuredClone(value);
  const freeze = (v: unknown): void => {
    if (v === null || typeof v !== 'object' || Object.isFrozen(v)) return;
    Object.freeze(v);
    for (const child of Object.values(v)) freeze(child);
  };
  freeze(copy);
  return copy;
}

/** By name, then id: a stable order for lists of workflows. */
export function byName(a: WorkflowRef, b: WorkflowRef): number {
  return a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
}

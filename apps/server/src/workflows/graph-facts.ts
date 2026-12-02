import type { WorkflowSummary } from '@transcoda/contract';
import {
  type Issue,
  RUN_SUBWORKFLOW_TYPE,
  type RunSubworkflowSettings,
  RunSubworkflowSettingsSchema,
  type WorkflowGraph,
} from '@transcoda/shared';

// Small facts the workflow service reads off a stored graph.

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

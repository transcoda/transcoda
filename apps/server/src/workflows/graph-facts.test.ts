import { RUN_SUBWORKFLOW_TYPE, type WorkflowGraph } from '@transcoda/shared';
import { describe, expect, it } from 'vitest';
import { corruptIssue, runSettings, triggerOf } from './graph-facts.ts';

type GraphNode = WorkflowGraph['nodes'][number];
const nodeOf = (type: string, settings: unknown = {}): GraphNode =>
  ({ id: type, type, position: { x: 0, y: 0 }, settings }) as unknown as GraphNode;
const graphOf = (...nodes: GraphNode[]): WorkflowGraph =>
  ({ nodes, edges: [] }) as unknown as WorkflowGraph;

describe('graph facts', () => {
  it('reads a Run sub-workflow node’s settings and nothing else', () => {
    expect(runSettings(nodeOf('core:input-manual'))).toBeNull();
    expect(runSettings(nodeOf(RUN_SUBWORKFLOW_TYPE, { workflowId: 42 }))).toBeNull();
  });

  it('names the stored graph that could not be read', () => {
    expect(corruptIssue('wf1', 3)).toEqual({
      severity: 'error',
      code: 'CORRUPT_GRAPH',
      message: 'The stored graph of wf1 version 3 could not be read',
    });
  });

  it('takes the first trigger in node order', () => {
    expect(triggerOf(graphOf())).toBeNull();
    expect(triggerOf(graphOf(nodeOf('core:encode'), nodeOf('core:input-webhook')))).toBe('webhook');
    expect(triggerOf(graphOf(nodeOf('core:input-manual'), nodeOf('core:input-library')))).toBe(
      'manual',
    );
  });
});

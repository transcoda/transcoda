import { RUN_SUBWORKFLOW_TYPE, type WorkflowGraph } from '@transcoda/shared';
import { describe, expect, it } from 'vitest';
import {
  byName,
  corruptIssue,
  deepFreeze,
  errorMessage,
  isUniqueViolation,
  runSettings,
  triggerOf,
} from './graph-facts.ts';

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

  it('freezes a deep copy, sorts by name then id, and reads errors', () => {
    const source = { a: { b: [1] } };
    const frozen = deepFreeze(source);
    expect(Object.isFrozen(frozen.a.b)).toBe(true);
    expect(Object.isFrozen(source.a)).toBe(false);
    const refs = [
      { id: '2', name: 'B' },
      { id: '9', name: 'A' },
      { id: '1', name: 'B' },
    ];
    expect(refs.sort(byName).map((r) => r.id)).toEqual(['9', '1', '2']);
    expect(errorMessage(new Error('boom'))).toBe('boom');
    expect(errorMessage(42)).toBe('42');
    const unique = Object.assign(new Error('x'), { code: 'SQLITE_CONSTRAINT_UNIQUE' });
    expect(isUniqueViolation(unique)).toBe(true);
    expect(isUniqueViolation(new Error('x'))).toBe(false);
  });
});

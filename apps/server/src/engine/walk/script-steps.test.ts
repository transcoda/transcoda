import { describe, expect, it } from 'vitest';
import { createCoreRegistry } from '../../nodes/registry.ts';
import { bareGraph, node } from '../../workflows/testing.ts';
import { dataKey, scriptValuePorts, stepsBefore } from './script-steps.ts';
import type { DataMemo } from './types.ts';

const SCRIPT = `// @output keep Keep
// @value tier low|high Tier
// @value title text? Title
function decide() { return { output: 'keep', values: { tier: 'high' } }; }
`;

const graph = bareGraph([
  node('in', 'core:input-manual'),
  node('s', 'core:script', { script: SCRIPT } as never, { label: 'Tier' }),
  node('t', 'core:script', { script: SCRIPT } as never),
]);
const s = graph.nodes[1] as (typeof graph.nodes)[number];

describe('scriptValuePorts', () => {
  it('a value port per declared value: what the script gave, null when left out', () => {
    expect(scriptValuePorts(s, { output: 'keep', values: { tier: 'high', title: null } })).toEqual({
      tier: 'high',
      title: null,
    });
  });

  it("a script that left by Error gave none: every value is 'unknown'", () => {
    expect(scriptValuePorts(s, { error: 'no luck' })).toEqual({
      tier: 'unknown',
      title: 'unknown',
    });
  });
});

describe('stepsBefore', () => {
  it("names a Script step's values, as later steps read them", () => {
    const memo: DataMemo = new Map([[dataKey([], 's'), { tier: 'high', title: null }]]);
    const refs = ['in', 's', 't'].map((nodeId, i) => ({
      workflowPath: [],
      nodeId,
      port: i < 2 ? (i === 0 ? 'file' : 'keep') : null,
      graph,
    }));
    expect(stepsBefore(refs, 't', createCoreRegistry(), memo)).toEqual([
      { node: 'in', title: 'Manual input', output: 'file' },
      { node: 's', title: 'Tier', output: 'keep', values: { tier: 'high', title: null } },
    ]);
  });
});

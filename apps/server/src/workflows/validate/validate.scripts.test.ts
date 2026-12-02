import type { WorkflowGraph } from '@transcoda/shared';
import { describe, expect, it } from 'vitest';
import { createCoreRegistry } from '../../nodes/registry.ts';
import { bareGraph, edge, node } from '../testing.ts';
import { ctx } from './testing.ts';
import { validateWorkflow } from './validate.ts';

// The Script node's checks (validate/scripts.ts), its header's outputs as real ports, and the off
// switch (TRANSCODA_SCRIPTS=false).

const CODE = `// @output big Big
// @output small Small
// @param minGb number Minimum (GB)
function decide() { return 'big'; }
`;

function graph(settings: Record<string, unknown>, from = 'big'): WorkflowGraph {
  return bareGraph(
    [
      node('in', 'core:input-manual'),
      node('s', 'core:script', settings as never),
      node('r', 'core:render'),
      node('ro', 'core:replace-original'),
    ],
    [edge('in', 's'), edge('s', 'r', { from }), edge('r', 'ro', { from: 'done' })],
  );
}

const registry = createCoreRegistry();
const issuesOf = (g: WorkflowGraph, scripts?: boolean) =>
  validateWorkflow(g, { ...ctx({ registry }), ...(scripts === undefined ? {} : { scripts }) });

describe('Script node validation', () => {
  it('a script with a header and its outputs wired is valid', () => {
    const issues = issuesOf(graph({ script: CODE, params: { minGb: 4 } }));
    expect(issues.filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('an edge from an output the header does not declare is refused', () => {
    const issues = issuesOf(graph({ script: CODE }, 'huge'));
    expect(issues.map((i) => i.code)).toContain('UNKNOWN_PORT');
  });

  it('names an empty script, header problems and bad parameter values', () => {
    expect(issuesOf(graph({ script: '' }))).toContainEqual(
      expect.objectContaining({
        code: 'INVALID_SETTINGS',
        message: 'Script: write the script',
        settingPath: 'script',
      }),
    );
    const bad = issuesOf(graph({ script: `// @output error\n${CODE}`, params: { minGb: 'x' } }));
    expect(bad).toContainEqual(
      expect.objectContaining({
        message: 'Script: "error" is the output every script has already; pick another id',
      }),
    );
    expect(bad).toContainEqual(
      expect.objectContaining({
        message: 'Script: Minimum (GB) must be a number',
        settingPath: 'params.minGb',
      }),
    );
  });

  it('a script that follows a shared value is refused', () => {
    const g = graph({ script: CODE });
    const s = g.nodes.find((n) => n.id === 's');
    if (s) s.links = { script: 'shared' };
    g.values = { entries: [{ name: 'shared', value: CODE, schema: { type: 'string' } }] } as never;
    expect(issuesOf(g).map((i) => i.message)).toContain(
      'Script: a script cannot follow a shared value',
    );
  });

  it('with TRANSCODA_SCRIPTS=false every Script node is unavailable', () => {
    const issues = issuesOf(graph({ script: CODE, params: {} }), false);
    expect(issues).toContainEqual(
      expect.objectContaining({
        severity: 'error',
        code: 'NODE_UNAVAILABLE',
        nodeId: 's',
      }),
    );
    expect(JSON.stringify(issues)).toContain('TRANSCODA_SCRIPTS=false');
  });
});

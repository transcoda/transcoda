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

describe('Script node values', () => {
  const COMPUTE = `// @value language language Original language
function compute() { return { language: 'eng' }; }
`;
  const read = (from: string, to: string) => ({
    ...edge(from, to, { from: 'language', to: 'language' }),
    id: `${from}-${to}-language`,
  });
  /** in → s (compute) → k → render → replace; with `first`, in → k → s → render. */
  function valueGraph(first = false): WorkflowGraph {
    return bareGraph(
      [
        node('in', 'core:input-manual'),
        node('s', 'core:script', { script: COMPUTE } as never),
        node('k', 'core:keep-languages'),
        node('r', 'core:render'),
        node('ro', 'core:replace-original'),
      ],
      [
        ...(first
          ? [edge('in', 'k'), edge('k', 's'), edge('s', 'r', { from: 'next' })]
          : [edge('in', 's'), edge('s', 'k', { from: 'next' }), edge('k', 'r')]),
        edge('r', 'ro', { from: 'done' }),
        read('s', 'k'),
      ],
    );
  }
  const errors = (g: WorkflowGraph) => issuesOf(g).filter((i) => i.severity === 'error');

  it('a step after the Script node reads its value through a data port', () => {
    expect(errors(valueGraph())).toEqual([]);
  });

  it('refuses a reader the file reaches before the Script node', () => {
    expect(errors(valueGraph(true))).toContainEqual(
      expect.objectContaining({
        code: 'SCRIPT_VALUE_BEFORE',
        edgeId: 's-k-language',
        message:
          'Keep languages reads a value of Script, but the file can reach Keep languages without passing Script first; connect it after Script',
      }),
    );
  });

  it('refuses a reader on a path around the Script node', () => {
    const g = bareGraph(
      [
        node('in', 'core:input-manual'),
        node('c', 'core:file-matches', { pathGlob: '**/*.mkv' } as never),
        node('s', 'core:script', { script: COMPUTE } as never),
        node('k', 'core:keep-languages'),
        node('r', 'core:render'),
        node('ro', 'core:replace-original'),
      ],
      [
        edge('in', 'c'),
        edge('c', 's', { from: 'pass' }),
        edge('c', 'k', { from: 'else' }),
        edge('s', 'k', { from: 'next' }),
        edge('k', 'r'),
        edge('r', 'ro', { from: 'done' }),
        read('s', 'k'),
      ],
    );
    expect(errors(g).map((i) => i.code)).toContain('SCRIPT_VALUE_BEFORE');
  });

  it('checks the port types: a number value cannot feed a language input', () => {
    const g = valueGraph();
    const s = g.nodes.find((n) => n.id === 's');
    if (s) s.settings = { script: '// @value language number\nfunction compute() {}' };
    expect(errors(g).map((i) => i.code)).toContain('PORT_TYPE_MISMATCH');
  });
});

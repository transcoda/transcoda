// A plugin finish step with outputs (SDK 1.6.0): the walk lists the steps behind every output, in
// finish order, each tagged with the outputs it needs (`when`); the step itself leaves by no port.
import { defineNode } from '@transcoda/sdk';
import type { Edge, FinishPhase } from '@transcoda/shared';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { filePort } from '../../nodes/core/common.ts';
import { edge, node } from '../../workflows/testing.ts';
import { expectCovered, ids, input, mainGraph, setup } from './testing.ts';
import { actionNode, walk } from './walk.ts';

const PLUGIN = { kind: 'plugin', name: 'example', version: '1.0.0' } as const;

/** A plugin finish node that picks Listed or Not listed when it runs. */
const scanNode = (type: string, finishPhase: FinishPhase = 'library-manager') =>
  defineNode({
    type,
    version: 1,
    kind: 'finish',
    finishPhase,
    title: 'Rescan',
    description: 'Rescans and says whether the file is listed.',
    icon: 'test',
    inputs: [filePort],
    outputs: [
      { id: 'listed', label: 'Listed', type: 'file' },
      { id: 'missing', label: 'Not listed', type: 'file' },
    ],
    settings: z.object({}),
    async finish() {
      return { actions: [{ kind: 'plugin', description: 'rescan', required: false }], reason: 'q' };
    },
  });

/** A plugin finish node with one output: what follows it runs whatever it answers. */
const singleNode = defineNode({
  type: 'example:single',
  version: 1,
  kind: 'finish',
  finishPhase: 'library-manager',
  title: 'Single',
  description: 'One output.',
  icon: 'test',
  inputs: [filePort],
  outputs: [filePort],
  settings: z.object({}),
  async finish() {
    return { actions: [{ kind: 'plugin', description: 'single', required: false }], reason: 'q' };
  },
});

function branchSetup() {
  const s = setup();
  s.deps.registry.add(
    [scanNode('example:scan'), scanNode('example:tell', 'notify'), singleNode].map((def) => ({
      def,
      source: PLUGIN,
    })),
  );
  return s;
}

const from = (id: string, port: string, to: string): Edge => ({
  id: `${id}-${port}-${to}`,
  from: { node: id, port },
  to: { node: to, port: 'file' },
});

const take = (nodeId: string, port: string) => [[{ workflowPath: [], nodeId, port }]];

describe('walk: plugin finish steps with outputs', () => {
  it('walks the steps behind every output, each with the output it needs', async () => {
    const { deps, trace } = branchSetup();
    const graph = mainGraph(
      [
        node('in', 'core:input-manual'),
        node('ro', 'core:replace-original'),
        node('scan', 'example:scan'),
        node('m', 'test:media'),
        node('n', 'test:note'),
      ],
      [
        edge('in', 'ro'),
        edge('ro', 'scan'),
        from('scan', 'listed', 'm'),
        from('scan', 'missing', 'n'),
      ],
    );
    const result = await walk(deps, input(graph));
    if (result.kind !== 'built') throw new Error(JSON.stringify(result));
    expect(ids(result.path)).toEqual(['in', 'ro', 'scan', 'm', 'n']);
    // It picks when it runs: no port yet.
    expect(result.path.find((s) => s.nodeId === 'scan')).toEqual({
      workflowPath: [],
      nodeId: 'scan',
      port: null,
    });
    expect(result.path.find((s) => s.nodeId === 'm')?.when).toEqual(take('scan', 'listed'));
    expect(result.path.find((s) => s.nodeId === 'n')?.when).toEqual(take('scan', 'missing'));
    expect(result.actions.map((a) => [actionNode(a)?.nodeId, a.when, a.branchOutputs])).toEqual([
      ['ro', undefined, undefined],
      ['scan', undefined, ['listed', 'missing']],
      ['m', take('scan', 'listed'), undefined],
      ['n', take('scan', 'missing'), undefined],
    ]);
    expectCovered(result.path, trace);
  });

  it('beside other steps on a shared output: phase order, and only the steps behind it are tagged', async () => {
    const { deps } = branchSetup();
    const graph = mainGraph(
      [
        node('in', 'core:input-manual'),
        node('ro', 'core:replace-original'),
        node('n', 'test:note'),
        node('scan', 'example:scan'),
        node('m', 'test:media'),
      ],
      [edge('in', 'ro'), edge('ro', 'n'), edge('ro', 'scan'), from('scan', 'listed', 'm')],
    );
    const result = await walk(deps, input(graph));
    if (result.kind !== 'built') throw new Error(JSON.stringify(result));
    expect(ids(result.path)).toEqual(['in', 'ro', 'scan', 'm', 'n']);
    expect(result.path.map((s) => s.when ?? null)).toEqual([
      null,
      null,
      null,
      take('scan', 'listed'),
      null,
    ]);
  });

  it('a step both outputs lead into runs on either (not when it took none)', async () => {
    const { deps } = branchSetup();
    const graph = mainGraph(
      [
        node('in', 'core:input-manual'),
        node('ro', 'core:replace-original'),
        node('scan', 'example:scan'),
        node('tell', 'example:tell'),
        node('n', 'test:note'),
      ],
      [
        edge('in', 'ro'),
        edge('ro', 'scan'),
        from('scan', 'listed', 'tell'),
        from('scan', 'missing', 'tell'),
        from('tell', 'listed', 'n'),
      ],
    );
    const result = await walk(deps, input(graph));
    if (result.kind !== 'built') throw new Error(JSON.stringify(result));
    expect(ids(result.path)).toEqual(['in', 'ro', 'scan', 'tell', 'n']);
    const either = [...take('scan', 'listed'), ...take('scan', 'missing')];
    expect(result.path.find((s) => s.nodeId === 'tell')?.when).toEqual(either);
    expect(result.path.find((s) => s.nodeId === 'n')?.when).toEqual(
      either.map((alt) => [...alt, { workflowPath: [], nodeId: 'tell', port: 'listed' }]),
    );
  });

  it('a chain of two: the second needs the first one’s output too', async () => {
    const { deps } = branchSetup();
    const graph = mainGraph(
      [
        node('in', 'core:input-manual'),
        node('ro', 'core:replace-original'),
        node('scan', 'example:scan'),
        node('tell', 'example:tell'),
        node('n', 'test:note'),
      ],
      [
        edge('in', 'ro'),
        edge('ro', 'scan'),
        from('scan', 'missing', 'tell'),
        from('tell', 'listed', 'n'),
      ],
    );
    const result = await walk(deps, input(graph));
    if (result.kind !== 'built') throw new Error(JSON.stringify(result));
    expect(result.path.find((s) => s.nodeId === 'n')?.when).toEqual([
      [
        { workflowPath: [], nodeId: 'scan', port: 'missing' },
        { workflowPath: [], nodeId: 'tell', port: 'listed' },
      ],
    ]);
  });

  it('bypassed, it passes the file on its first output only, and nothing is tagged', async () => {
    const { deps } = branchSetup();
    const graph = mainGraph(
      [
        node('in', 'core:input-manual'),
        node('ro', 'core:replace-original'),
        node('scan', 'example:scan', {}, { bypassed: true }),
        node('m', 'test:media'),
        node('n', 'test:note'),
      ],
      [
        edge('in', 'ro'),
        edge('ro', 'scan'),
        from('scan', 'listed', 'm'),
        from('scan', 'missing', 'n'),
      ],
    );
    const result = await walk(deps, input(graph));
    if (result.kind !== 'built') throw new Error(JSON.stringify(result));
    expect(ids(result.path)).toEqual(['in', 'ro', 'scan', 'm']);
    expect(result.path.find((s) => s.nodeId === 'scan')?.port).toBe('listed');
    expect(result.actions.every((a) => a.when === undefined)).toBe(true);
  });

  it('a plugin finish step with one output is no branch: what follows it is untagged', async () => {
    const { deps } = branchSetup();
    const graph = mainGraph(
      [
        node('in', 'core:input-manual'),
        node('ro', 'core:replace-original'),
        node('one', 'example:single'),
        node('n', 'test:note'),
      ],
      [edge('in', 'ro'), edge('ro', 'one'), edge('one', 'n')],
    );
    const result = await walk(deps, input(graph));
    if (result.kind !== 'built') throw new Error(JSON.stringify(result));
    expect(ids(result.path)).toEqual(['in', 'ro', 'one', 'n']);
    expect(result.path.find((s) => s.nodeId === 'one')?.port).toBe('file');
    expect(result.actions.map((a) => a.when ?? a.branchOutputs ?? null)).toEqual([
      null,
      null,
      null,
    ]);
  });

  it('behind a size gate’s No the branch is tagged the same way', async () => {
    const { deps } = branchSetup();
    const graph = mainGraph(
      [
        node('in', 'core:input-manual'),
        node('g', 'core:size-gate', { minSavingPercent: 20 }),
        node('ro', 'core:replace-original'),
        node('tell', 'example:tell'),
        node('n', 'test:note'),
      ],
      [
        edge('in', 'g'),
        edge('g', 'ro', { from: 'pass' }),
        edge('g', 'tell', { from: 'else' }),
        from('tell', 'missing', 'n'),
      ],
    );
    const result = await walk(deps, input(graph));
    if (result.kind !== 'built') throw new Error(JSON.stringify(result));
    const gate = result.gates[0];
    expect(gate?.elsePath.map((s) => [s.nodeId, s.port, s.when ?? null])).toEqual([
      ['tell', null, null],
      ['n', null, take('tell', 'missing')],
    ]);
    expect(
      gate?.elseActions.map((a) => [
        actionNode(a)?.nodeId,
        a.when ?? null,
        a.branchOutputs ?? null,
      ]),
    ).toEqual([
      ['tell', null, ['listed', 'missing']],
      ['n', take('tell', 'missing'), null],
    ]);
  });

  it('only finish steps can follow one of its outputs', async () => {
    const { deps } = branchSetup();
    const graph = mainGraph(
      [
        node('in', 'core:input-manual'),
        node('ro', 'core:replace-original'),
        node('scan', 'example:scan'),
        node('a', 'test:act', { arg: 'x' }),
      ],
      [edge('in', 'ro'), edge('ro', 'scan'), from('scan', 'missing', 'a')],
    );
    const result = await walk(deps, input(graph));
    expect(result).toMatchObject({
      kind: 'failed',
      nodeId: 'a',
      reason: 'Act comes after a finish node; only finish nodes may follow one',
    });
  });
});

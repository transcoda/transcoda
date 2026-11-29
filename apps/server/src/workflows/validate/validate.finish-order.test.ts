import { defineNode } from '@transcoda/sdk';
import {
  FINISH_PHASES,
  type FinishPhase,
  finishPathAfter,
  finishStepFits,
  portShown,
  RENDER_TYPE,
} from '@transcoda/shared';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { filePort } from '../../nodes/core/common.ts';
import { bareGraph, edge, node, testRegistry } from '../testing.ts';
import { walkPathRules } from './paths.ts';
import { ctx } from './testing.ts';

// The editor's "+" search offers the next step from finishStepFits / finishPathAfter
// (@transcoda/shared). This checks them against the validator for every finish step's output and
// every step that takes a file, so the offer and the validator cannot drift apart (#279).

const phaseNode = (phase: FinishPhase) =>
  defineNode({
    type: `test:phase-${phase}`,
    version: 1,
    kind: 'finish',
    finishPhase: phase,
    title: `Phase ${phase}`,
    description: 'd',
    icon: 'x',
    inputs: [filePort],
    outputs: [filePort],
    settings: z.object({}),
  });

/** A plugin finish step with outputs (SDK 1.6.0): what follows each obeys the phase order too. */
const branching = defineNode({
  type: 'test:branching',
  version: 1,
  kind: 'finish',
  finishPhase: 'library-manager',
  title: 'Branching',
  description: 'd',
  icon: 'x',
  inputs: [filePort],
  outputs: [
    { id: 'listed', label: 'Listed', type: 'file' },
    { id: 'missing', label: 'Not listed', type: 'file' },
  ],
  settings: z.object({}),
});

const registry = testRegistry(...FINISH_PHASES.map(phaseNode), branching);
const defs = registry.list().map((entry) => entry.def);

/** Every finish step's file outputs shown by default: where the "+" search offers finish steps. */
const sources = defs
  .filter((d) => d.kind === 'finish')
  .flatMap((d) =>
    d.outputs
      .filter((p) => p.type === 'file' && portShown(p, {}))
      .map((p) => [d.type, p.id] as const),
  );

/** Every step that takes a file in a main workflow. */
const candidates = defs.filter(
  (d) =>
    d.kind !== 'trigger' && d.kind !== 'subworkflow-io' && d.inputs.some((p) => p.type === 'file'),
);

/** Whether the validator reports a path error on `c` in in → Render → `src` --port--> `c`. */
function validatorAccepts(srcType: string, port: string, cType: string): boolean {
  const c = candidates.find((d) => d.type === cType);
  const into = c?.inputs.find((p) => p.type === 'file')?.id ?? 'file';
  const viaRender = srcType !== RENDER_TYPE;
  const g = bareGraph(
    [
      node('in', 'core:input-manual'),
      ...(viaRender ? [node('r', RENDER_TYPE)] : []),
      node('s', srcType),
      node('c', cType),
    ],
    [
      ...(viaRender ? [edge('in', 'r'), edge('r', 's', { from: 'done' })] : [edge('in', 's')]),
      edge('s', 'c', { from: port, to: into }),
    ],
  );
  const { issues } = walkPathRules(g, ctx({ registry }));
  return !issues.some((i) => i.severity === 'error' && i.nodeId === 'c');
}

describe('the "+" search offer matches the validator', () => {
  it('covers the gates, Render and every phase', () => {
    expect(sources).toEqual(
      expect.arrayContaining([
        ['core:size-gate', 'pass'],
        ['core:size-gate', 'else'],
        ['core:approval', 'pass'],
        ['core:approval', 'else'],
        ['core:approval', 'waiting'],
        [RENDER_TYPE, 'done'],
        ['test:branching', 'listed'],
        ['test:branching', 'missing'],
      ]),
    );
    expect(candidates.map((d) => d.type)).toEqual(
      expect.arrayContaining(['core:approval', 'core:size-gate', 'core:video-is']),
    );
  });

  it.each(sources)('after %s (%s)', (srcType, port) => {
    const src = defs.find((d) => d.type === srcType);
    if (!src) throw new Error(`no ${srcType}`);
    const path = finishPathAfter(src, port);
    const offered = candidates.filter((c) => finishStepFits(c, path)).map((c) => c.type);
    const accepted = candidates
      .filter((c) => validatorAccepts(srcType, port, c.type))
      .map((c) => c.type);
    expect(offered.sort()).toEqual(accepted.sort());
  });

  it("offers Approval after the size gate's Yes, and not after its No (#279)", () => {
    const gate = defs.find((d) => d.type === 'core:size-gate');
    const approval = defs.find((d) => d.type === 'core:approval');
    if (!gate || !approval) throw new Error('missing core nodes');
    expect(finishStepFits(approval, finishPathAfter(gate, 'pass'))).toBe(true);
    expect(finishStepFits(approval, finishPathAfter(gate, 'else'))).toBe(false);
  });
});

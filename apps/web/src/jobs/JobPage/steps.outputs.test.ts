// A plugin finish step with outputs on the job page's steps list (SDK 1.6.0): it says which output
// it took, and a step behind another output says it did not run and why. Before it picks (a dry
// run), a step behind one of its outputs says which.
import type { WalkStep } from '@transcoda/contract';
import { describe, expect, it } from 'vitest';
import { decisions } from '../../editor/trace/trace-overlay.ts';
import {
  DRY_OUTPUTS_PATH,
  DRY_OUTPUTS_TRACE,
  OUTPUTS_PATH,
  OUTPUTS_TRACE,
  outputsCatalog,
  outputsGraph,
} from '../../testing/fixtures/plugin-outputs.ts';
import { type StepContext, steps } from './steps.ts';

const DONE: StepContext = {
  dryRun: false,
  state: 'done',
  probe: null,
  libraryName: 'Shows',
  workflowId: 'w1',
  dependsOnSize: false,
  replacedTo: 'recycle',
};

const listed = (settled: boolean, ctx: StepContext) =>
  steps(
    decisions(
      OUTPUTS_TRACE,
      outputsGraph(),
      outputsCatalog,
      new Map(),
      OUTPUTS_PATH,
      new Map(),
      settled,
    ),
    ctx,
  ).map((s) => [s.decision.nodeId, s.badge, s.sentence]);

describe('steps: a plugin finish step with outputs', () => {
  it('names the output it took; the step behind the other one did not run', () => {
    expect(listed(true, DONE).slice(-3)).toEqual([
      ['scan', 'finish', 'The library does not list the file → Not listed'],
      ['yes', 'not-run', "Didn't run: Rescan library took “Not listed”"],
      ['no', 'finish', 'Sent'],
    ]);
  });

  it('while the job runs, nothing is said to be skipped yet', () => {
    const running = listed(false, { ...DONE, state: 'replacing', replacedTo: null });
    expect(running.find(([id]) => id === 'yes')?.[1]).toBe('finish');
  });
});

describe('steps: a dry run behind a plugin finish step with outputs', () => {
  const dry = (path: WalkStep[]) =>
    steps(
      decisions(
        DRY_OUTPUTS_TRACE,
        outputsGraph(),
        outputsCatalog,
        new Map(),
        path,
        new Map(),
        true,
      ),
      { ...DONE, dryRun: true },
    ).map((s) => [s.decision.nodeId, s.badge, s.sentence]);
  const take = (port: string) => ({ workflowPath: [], nodeId: 'scan', port });

  it('says which output each later step needs', () => {
    expect(dry(DRY_OUTPUTS_PATH).slice(-2)).toEqual([
      ['yes', 'finish', 'If Rescan library takes “Listed”: Send after the write'],
      ['no', 'finish', 'If Rescan library takes “Not listed”: Send after the write'],
    ]);
  });

  it('a step behind either output names both', () => {
    const either = [[take('listed')], [take('missing')]];
    const path = DRY_OUTPUTS_PATH.map((s) => (s.nodeId === 'no' ? { ...s, when: either } : s));
    expect(dry(path).at(-1)?.[2]).toBe(
      'If Rescan library takes “Listed”, or Rescan library takes “Not listed”: Send after the write',
    );
  });

  it('once the step picked, the step behind the output taken says nothing more', () => {
    const path = DRY_OUTPUTS_PATH.filter((s) => s.nodeId !== 'yes').map((s) =>
      s.nodeId === 'scan' ? { ...s, port: 'missing' } : s,
    );
    expect(dry(path).at(-1)).toEqual(['no', 'finish', 'Send after the write']);
  });
});

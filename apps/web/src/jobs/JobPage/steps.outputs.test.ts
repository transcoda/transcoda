// A plugin finish step with outputs on the job page's steps list (SDK 1.6.0): it says which output
// it took, and a step behind another output says it did not run and why.
import { describe, expect, it } from 'vitest';
import { decisions } from '../../editor/trace/trace-overlay.ts';
import {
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

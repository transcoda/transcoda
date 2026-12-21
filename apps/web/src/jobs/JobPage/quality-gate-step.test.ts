import { describe, expect, it } from 'vitest';
import type { Decision } from '../../editor/trace/trace-overlay.ts';
import { gateSentence } from './quality-gate-step.ts';
import { type StepContext, steps } from './steps.ts';

const gate = (over: Partial<Decision> = {}): Decision => ({
  key: '7',
  attempt: 1,
  depth: 0,
  title: 'Quality gate',
  reason: 'quality gate: VMAF at least 93 (sampled)',
  findings: {},
  nodeId: 'qg',
  workflowPath: [],
  kind: 'finish',
  type: 'core:quality-gate',
  settings: { minVmaf: 93 },
  phase: 'finish',
  changes: null,
  within: null,
  plugin: false,
  port: null,
  untaken: false,
  waited: false,
  branch: null,
  took: null,
  skippedBy: null,
  ...over,
});

const DRY: StepContext = {
  dryRun: true,
  state: 'dry_run',
  probe: null,
  libraryName: 'Movies',
  workflowId: 'w1',
  dependsOnSize: false,
  replacedTo: null,
};
const DONE: StepContext = { ...DRY, dryRun: false, state: 'done', replacedTo: 'recycle' };
const one = (d: Decision, ctx: StepContext) => steps([d], ctx)[0];

describe('the Quality gate step', () => {
  it('before it measured: what it keeps, how it measures', () => {
    expect(one(gate(), DRY)).toMatchObject({
      badge: 'check',
      sentence:
        'Keeps the result only if it scores at least VMAF 93 against the source (sampled parts)',
    });
    expect(
      gateSentence(gate({ settings: { minVmaf: 95, measure: 'full' } }), false, false, false),
    ).toBe('Keeps the result only if it scores at least VMAF 95 against the source (every frame)');
  });

  it('a real run: the score, and what followed', () => {
    const passed = gate({ branch: 'pass', findings: { minVmaf: 93, vmaf: 95.04 } });
    expect(one(passed, DONE)?.sentence).toBe(
      'The result scored VMAF 95.0 (at least 93 needed), so the finish steps went ahead',
    );
    const missed = gate({ branch: 'else', findings: { minVmaf: 93, vmaf: 81.26 } });
    expect(one(missed, { ...DONE, state: 'kept_original' })?.sentence).toBe(
      'The result scored only VMAF 81.3 (at least 93 needed), so the original was kept',
    );
  });

  it('an upscale: scored scaled back to the source, against the upscale minimum', () => {
    const passed = gate({
      branch: 'pass',
      findings: { minVmaf: 90, vmaf: 94.86, mode: 'roundtrip' },
    });
    expect(one(passed, DONE)?.sentence).toBe(
      "The result scored VMAF 94.9 scaled back to the source's size (at least 90 needed for an upscale), so the finish steps went ahead",
    );
  });

  it('a test encode: what a real run would do', () => {
    const missed = gate({ branch: 'else', findings: { minVmaf: 93, vmaf: 70 } });
    expect(one(missed, { ...DRY, state: 'kept_original' })?.sentence).toBe(
      'The test encode scored VMAF 70.0 (at least 93 needed), so a real run would keep the original',
    );
    const passed = gate({ branch: 'pass', findings: { minVmaf: 93, vmaf: 97 } });
    expect(gateSentence(passed, true, false, true)).toBe(
      'The test encode scored VMAF 97.0 (at least 93 needed), so a real run would replace the original',
    );
  });

  it('a copied video: nothing to score', () => {
    const copied = gate({ branch: 'pass', findings: { minVmaf: 93, nothingToMeasure: true } });
    expect(one(copied, DONE)?.sentence).toBe(
      'The video was not re-encoded, so there was nothing to score',
    );
  });

  it('a Size gate keeps its own words', () => {
    const size = gate({ type: 'core:size-gate', settings: { minSavingPercent: 20 } });
    expect(gateSentence(size, true, false, false)).toBe(
      'Keeps the result only if it is at least 20% smaller',
    );
  });
});

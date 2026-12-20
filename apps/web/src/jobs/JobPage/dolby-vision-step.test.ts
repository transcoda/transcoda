import type { TraceChanges } from '@transcoda/shared';
import { describe, expect, it } from 'vitest';
import type { Decision } from '../../editor/trace/trace-overlay.ts';
import { dolbyVisionStep } from './dolby-vision-step.ts';
import { type StepContext, steps } from './steps.ts';

const decision = (findings: Decision['findings']): Decision => ({
  key: '4',
  nodeId: 'dv',
  title: 'Convert Dolby Vision',
  attempt: 1,
  depth: 0,
  reason: '',
  findings,
  workflowPath: [],
  kind: 'action',
  type: 'core:dolby-vision',
  settings: {},
  phase: 'build',
  changes: null,
  within: null,
  plugin: false,
  port: 'file',
  untaken: false,
  waited: false,
  took: null,
  skippedBy: null,
  branch: null,
});

const other: TraceChanges = {
  dropped: [],
  added: [],
  converted: [],
  defaults: [],
  reordered: false,
  other: true,
};

describe('Convert Dolby Vision on the job page', () => {
  it('names the converted video', () => {
    const d = decision({
      converted: [{ track: 'video #0', enhancementLayer: 'mel' }],
      skipped: [],
    });
    expect(dolbyVisionStep(d, other, null, false)).toEqual({
      sentence: 'Converts video #0 from Dolby Vision profile 7 to 8.1',
      notes: [],
    });
    expect(dolbyVisionStep(d, other, null, true).sentence).toBe(
      'Converted video #0 from Dolby Vision profile 7 to 8.1',
    );
  });

  it('says that a full enhancement layer is lost', () => {
    const d = decision({
      converted: [{ track: 'video #0', enhancementLayer: 'fel' }],
      skipped: [],
    });
    expect(dolbyVisionStep(d, other, null, true).notes).toEqual([
      { text: "Video #0's full enhancement layer was dropped: its extra picture detail is lost" },
    ]);
  });

  it('says why a video was left as it is', () => {
    const d = decision({
      converted: [],
      skipped: [{ track: 'video #0', reason: 'already Dolby Vision profile 8' }],
    });
    expect(dolbyVisionStep(d, other, null, false)).toEqual({
      sentence: 'No video is converted',
      notes: [{ text: "Video #0 wasn't converted: already Dolby Vision profile 8" }],
    });
  });
});

describe('Convert Dolby Vision in the steps list', () => {
  const DRY: StepContext = {
    dryRun: true,
    state: 'dry_run',
    probe: null,
    libraryName: 'Films',
    workflowId: 'w1',
    dependsOnSize: false,
    replacedTo: null,
  };
  const d = {
    ...decision({ converted: [{ track: 'video #0', enhancementLayer: 'mel' }], skipped: [] }),
    changes: other,
  };

  it('is a change, worded by its own sentence', () => {
    expect(steps([d], DRY)[0]).toMatchObject({
      badge: 'change',
      sentence: 'Converts video #0 from Dolby Vision profile 7 to 8.1',
    });
    const done: StepContext = { ...DRY, dryRun: false, state: 'done', replacedTo: 'recycle' };
    expect(steps([d], done)[0]?.sentence).toBe(
      'Converted video #0 from Dolby Vision profile 7 to 8.1',
    );
  });
});

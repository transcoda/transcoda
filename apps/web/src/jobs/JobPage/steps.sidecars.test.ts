import { describe, expect, it } from 'vitest';
import type { Decision } from '../../editor/trace/trace-overlay.ts';
import { type StepContext, steps } from './steps.ts';

const decision = (
  over: Partial<Decision> & Pick<Decision, 'key' | 'nodeId' | 'title'>,
): Decision => ({
  attempt: 1,
  depth: 0,
  reason: '',
  findings: {},
  workflowPath: [],
  kind: 'action',
  type: null,
  settings: {},
  phase: 'build',
  changes: null,
  within: null,
  plugin: false,
  port: 'file',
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
  libraryName: 'Shows',
  workflowId: 'w1',
  dependsOnSize: false,
  replacedTo: null,
};
const DONE: StepContext = { ...DRY, dryRun: false, state: 'done', replacedTo: 'recycle' };

describe('steps: a job whose only change is writing subtitle files', () => {
  it('only subtitle files to write: the write steps keep the video, and the gate measures nothing', () => {
    const fin = (key: string, nodeId: string, title: string, type: string, extra = {}) =>
      decision({ key, nodeId, title, kind: 'finish', type, phase: 'finish', ...extra });
    const gate = fin('1', 'sg', 'Size gate', 'core:size-gate', {
      branch: 'pass',
      findings: { minSavingPercent: 20, sidecarsOnly: true },
    });
    const ro = fin('2', 'ro', 'Replace original', 'core:replace-original');
    const mc = fin('3', 'mc', 'Move or copy', 'core:move-copy', {
      settings: { mode: 'move', outputRoot: '/out' },
    });
    const done = { ...DONE, replacedTo: null, sidecarsOnly: true };
    expect(steps([gate, ro, mc], done).map((s) => s.sentence)).toEqual([
      'Nothing was encoded, only subtitle files are written, so there was nothing to measure',
      'Wrote the subtitle files next to the video; the video was kept as it is',
      'Copied the video as it is to /out, with the subtitle files next to it',
    ]);
    const dry = { ...DRY, sidecarsOnly: true };
    expect(steps([gate, ro, mc], dry).map((s) => s.sentence)).toEqual([
      'Nothing is encoded, only subtitle files are written, so there is nothing to measure',
      'Would write the subtitle files next to the video and keep the video as it is',
      'Would copy the video as it is to /out, with the subtitle files next to it',
    ]);
    // Nothing is verified before them: no "After verification" badge.
    expect(steps([gate, ro, mc], done).map((s) => s.badge)).toEqual(['check', null, null]);
    expect(steps([ro], { ...done, state: 'encoding' })[0]?.sentence).toBe(
      'Writes the subtitle files next to the video once they are extracted',
    );
  });
});

import type { TraceChanges } from '@transcoda/shared';
import { describe, expect, it } from 'vitest';
import type { Decision } from '../../editor/trace/trace-overlay.ts';
import { extractSubtitles } from './subtitle-steps.ts';

const decision = (findings: Decision['findings']): Decision => ({
  key: '6',
  nodeId: 'xs',
  title: 'Extract subtitles to files',
  attempt: 1,
  depth: 0,
  reason: '',
  findings,
  workflowPath: [],
  kind: 'action',
  type: 'core:extract-subtitles',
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

const none: TraceChanges = {
  dropped: [],
  added: [],
  converted: [],
  defaults: [],
  reordered: false,
  other: true,
};

describe('Extract subtitles to files on the job page', () => {
  it('names the files, the tracks taken out, and what was skipped', () => {
    const d = decision({
      written: ['Example.en.srt', 'Example.de.forced.srt'],
      skipped: [
        { track: 'subtitle #4', reason: 'an image subtitle (PGS); image subtitles are off' },
      ],
    });
    const dropped = (index: number, language: string) => ({
      index,
      type: 'subtitle' as const,
      codec: 'subrip',
      forced: false,
      language,
    });
    const removed = { ...none, dropped: [dropped(2, 'eng'), dropped(3, 'deu')] };
    expect(extractSubtitles(d, removed, null, false)).toEqual({
      sentence:
        'Writes Example.en.srt and Example.de.forced.srt next to the video, and removes the tracks from the file',
      notes: [
        { text: "Subtitle #4 wasn't written: an image subtitle (PGS); image subtitles are off" },
      ],
    });
    expect(extractSubtitles(d, none, null, true).sentence).toBe(
      'Wrote Example.en.srt and Example.de.forced.srt next to the video',
    );
  });

  it('says when no track is written', () => {
    expect(extractSubtitles(decision({ written: [], skipped: [] }), none, null, false)).toEqual({
      sentence: 'No subtitle track is written to a file',
      notes: [],
    });
  });
});

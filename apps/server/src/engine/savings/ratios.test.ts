import { describe, expect, it } from 'vitest';
import type { MeasuredResult } from '../../db/repos/library-savings.ts';
import { classKey, MIN_RESULTS, quantile, ratioTable, savingAt } from './ratios.ts';

const summary = (codec: string, width: number, height: number) =>
  JSON.stringify({
    video: { codec, width, height, hdr: null },
    audioCodecs: [],
    audioLanguages: [],
    subtitleLanguages: [],
  });

const measured = (after: number, o: Partial<MeasuredResult> = {}): MeasuredResult => ({
  beforeBytes: 1000,
  afterBytes: after,
  command: 'ffmpeg -i /in.mkv -c:0 libx265 -crf:0 24 /out.mkv',
  sourceSummary: summary('h264', 1920, 1080),
  ...o,
});

describe('quantile', () => {
  it('interpolates between neighbours', () => {
    expect(quantile([1, 2, 3, 4, 5], 0.25)).toBe(2);
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(quantile([1, 2, 3, 4], 0.75)).toBe(3.25);
    expect(quantile([7], 0.25)).toBe(7);
  });
});

describe('ratioTable', () => {
  it('groups by source codec, resolution class and encode, with quartiles from the floor up', () => {
    const table = ratioTable([
      ...[300, 400, 500, 600, 700].map((a) => measured(a)),
      ...[500, 500].map((a) => measured(a, { sourceSummary: summary('h264', 1280, 720) })),
    ]);
    const key = classKey(
      { codec: 'h264', resolution: '1080p' },
      { encoder: 'libx265', settings: ['crf 24'] },
    );
    expect(table.get(key)).toEqual({
      ratios: [0.3, 0.4, 0.5, 0.6, 0.7],
      quartiles: { q1: 0.4, median: 0.5, q3: 0.6 },
    });
    const small = classKey(
      { codec: 'h264', resolution: '720p' },
      { encoder: 'libx265', settings: ['crf 24'] },
    );
    expect(table.get(small)).toEqual({ ratios: [0.5, 0.5], quartiles: null });
    expect(MIN_RESULTS).toBeGreaterThan(2);
  });

  it('leaves out a result without a video source or a video encode', () => {
    const table = ratioTable([
      measured(500, { sourceSummary: null }),
      measured(500, { sourceSummary: 'not json' }),
      measured(500, { command: 'ffmpeg -i /in.mkv -c:0 copy /out.mkv' }),
    ]);
    expect(table.size).toBe(0);
  });
});

describe('savingAt', () => {
  it('saves the difference, or nothing below a size gate’s minimum', () => {
    expect(savingAt(1000, 0.4, null)).toBeCloseTo(600);
    expect(savingAt(1000, 0.4, 50)).toBeCloseTo(600);
    expect(savingAt(1000, 0.6, 50)).toBe(0);
    // Without a gate a larger output replaces all the same.
    expect(savingAt(1000, 1.1, null)).toBeCloseTo(-100);
  });
});

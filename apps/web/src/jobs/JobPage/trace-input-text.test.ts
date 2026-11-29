import { describe, expect, it } from 'vitest';
import { cutText, trackLines } from './trace-input-text.ts';

const track = (over: Partial<Parameters<typeof trackLines>[0][number]>) => ({
  index: 0,
  type: 'audio' as const,
  codec: 'aac',
  language: null,
  default: false,
  forced: false,
  ...over,
});

describe('trackLines', () => {
  it('numbers each type in order and names codec, language and flags', () => {
    expect(
      trackLines([
        track({ type: 'video', codec: 'hevc', default: true }),
        track({ index: 1, language: 'eng', default: true }),
        track({ index: 2, codec: 'ac3', language: 'jpn' }),
        track({ index: 3, type: 'subtitle', codec: 'subrip', language: 'jpn', forced: true }),
        track({ index: -1, type: 'subtitle', codec: 'subrip', file: 'Harbor.en.srt' }),
      ]).map((l) => l.text),
    ).toEqual([
      'Video 1 · HEVC · default',
      'Audio 1 · AAC · English · default',
      'Audio 2 · AC-3 · Japanese',
      'Subtitle 1 · SRT · Japanese · forced',
      'Subtitle from Harbor.en.srt · SRT',
    ]);
  });

  it('says how much the trace left out', () => {
    expect(cutText(1, 'track', 'tracks')).toBe('1 more track the trace left out');
    expect(cutText(4, 'track', 'tracks')).toBe('4 more tracks the trace left out');
  });
});

import type { StreamPlan } from '@transcoda/sdk';
import { describe, expect, it } from 'vitest';
import {
  awaitsQualitySearch,
  nextQuality,
  pickQuality,
  QUALITY_SEARCH_STEPS,
  type QualityTry,
  qualityRange,
  renderQuality,
} from './quality-target.ts';

/** Runs the search against a score function; the tries in order and the pick. */
function search(codec: string, target: number, score: (q: number) => number) {
  const range = qualityRange(codec);
  const tried: QualityTry[] = [];
  for (
    let q = nextQuality(range, target, tried);
    q !== null;
    q = nextQuality(range, target, tried)
  ) {
    tried.push({ quality: q, vmaf: score(q) });
  }
  return { tried: tried.map((t) => t.quality), pick: pickQuality(target, tried) };
}

describe('qualityRange', () => {
  it('keeps H.264 and HEVC to 14–38 and AV1 to its wider scale; anything else as HEVC', () => {
    expect(qualityRange('hevc')).toEqual({ min: 14, max: 38, start: 24 });
    expect(qualityRange('h264')).toEqual({ min: 14, max: 38, start: 22 });
    expect(qualityRange('av1')).toEqual({ min: 18, max: 52, start: 32 });
    expect(qualityRange('vp9')).toEqual(qualityRange('hevc'));
  });
});

describe('nextQuality and pickQuality', () => {
  it('starts at the start, then interpolates between a pass and a miss', () => {
    // 110 - q: 15 is the highest that reaches 95.
    expect(search('h264', 95, (q) => 110 - q)).toEqual({
      tried: [22, 15, 16],
      pick: { quality: 15, vmaf: 95, reached: true },
    });
  });

  it('steps up while every try passes, and stops at the ceiling', () => {
    expect(search('hevc', 90, () => 99)).toEqual({
      tried: [24, 32, 38],
      pick: { quality: 38, vmaf: 99, reached: true },
    });
  });

  it('steps down while every try misses, and stops at the floor without reaching it', () => {
    expect(search('hevc', 95, () => 80)).toEqual({
      tried: [24, 16, 14],
      pick: { quality: 14, vmaf: 80, reached: false },
    });
  });

  it('uses at most QUALITY_SEARCH_STEPS tries', () => {
    // A score that jumps around: never two tries pin it down.
    const noisy = (q: number) => (q % 2 === 0 ? 96 : 94) - (q - 24) * 0.01;
    expect(search('av1', 95, noisy).tried.length).toBeLessThanOrEqual(QUALITY_SEARCH_STEPS);
  });

  it('finds the exact answer for any steady score within the range', () => {
    for (let answer = 14; answer <= 38; answer++) {
      for (const slope of [0.4, 1, 2.5]) {
        const score = (q: number) => 95 - (q - answer) * slope;
        const { pick, tried } = search('hevc', 95, score);
        expect(pick, `answer ${answer}, slope ${slope}`).toMatchObject({
          quality: answer,
          reached: true,
        });
        expect(tried.length).toBeLessThanOrEqual(QUALITY_SEARCH_STEPS);
      }
    }
  });

  it('picks nothing without tries', () => {
    expect(pickQuality(95, [])).toBeNull();
  });
});

describe('a stream awaiting the search', () => {
  const video = (over: Partial<StreamPlan>): StreamPlan =>
    ({
      sourceIndex: 0,
      type: 'video',
      keep: true,
      mode: 'convert',
      codec: 'hevc',
      quality: null,
      targetVmaf: 95,
      ...over,
    }) as StreamPlan;

  it('renders at the start until the search sets its quality', () => {
    expect(awaitsQualitySearch(video({}))).toBe(true);
    expect(renderQuality(video({}))).toBe(24);
    expect(renderQuality(video({ codec: 'av1' }))).toBe(32);
    expect(awaitsQualitySearch(video({ quality: 27 }))).toBe(false);
    expect(renderQuality(video({ quality: 27 }))).toBe(27);
  });

  it('is not one without a target, or in copy mode', () => {
    expect(renderQuality(video({ targetVmaf: undefined }))).toBeNull();
    expect(awaitsQualitySearch(video({ mode: 'copy' }))).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import { probeOf, withStream } from '../testing/builders.ts';
import { filteredSize, filterNotes, filterProblem, hasFilters, shownSize } from './filters.ts';
import { diffFromProbe, modelFromProbe } from './model.ts';
import { lowestLevel, planIssues } from './targets.ts';

describe('video filters', () => {
  it('hasFilters: only a deinterlace, a crop or a scale counts', () => {
    expect(hasFilters(undefined)).toBe(false);
    expect(hasFilters({})).toBe(false);
    expect(hasFilters({ deinterlace: false })).toBe(false);
    expect(hasFilters({ deinterlace: true })).toBe(true);
    expect(hasFilters({ scale: { width: 2, height: 2 } })).toBe(true);
  });

  it('filterProblem accepts whole, even pixels and nothing else', () => {
    expect(filterProblem(undefined)).toBeNull();
    expect(
      filterProblem({
        deinterlace: true,
        crop: { width: 1920, height: 800, x: 0, y: 140 },
        scale: { width: 1280, height: 534 },
      }),
    ).toBeNull();
    expect(filterProblem({ crop: { width: 1920, height: 800, x: 1, y: 140 } })).toMatch(/even x/);
    expect(filterProblem({ scale: { width: 1280, height: '534' } })).toMatch(/scale/);
    expect(filterProblem(null)).toMatch(/object/);
  });

  it('shownSize swaps a quarter-turned picture; filteredSize is the last change', () => {
    const [plain, turned, unknown] = probeOf([
      { width: 1920, height: 1080 },
      { width: 1920, height: 1080, rotation: 90 },
      {},
    ]).streams;
    expect(shownSize(plain as never)).toEqual({ width: 1920, height: 1080 });
    expect(shownSize(turned as never)).toEqual({ width: 1080, height: 1920 });
    expect(shownSize(unknown as never)).toBeNull();
    const shown = { width: 1920, height: 1080 };
    expect(filteredSize(undefined, shown)).toBe(shown);
    expect(filteredSize({ crop: { width: 1920, height: 800, x: 0, y: 140 } }, shown)).toEqual({
      width: 1920,
      height: 800,
    });
    expect(
      filteredSize(
        { crop: { width: 1920, height: 800, x: 0, y: 140 }, scale: { width: 1280, height: 534 } },
        shown,
      ),
    ).toEqual({ width: 1280, height: 534 });
  });

  it('the plan note names each change after the conversion', () => {
    const probe = probeOf([{ codec: 'h264', width: 1920, height: 1080 }]);
    const model = withStream(modelFromProbe(probe), 0, {
      mode: 'convert',
      codec: 'hevc',
      encoder: 'libx265',
      quality: 24,
      pixelFormat: 'yuv420p',
      videoFilters: {
        deinterlace: true,
        crop: { width: 1920, height: 800, x: 0, y: 140 },
        scale: { width: 1280, height: 534 },
      },
    });
    expect(diffFromProbe(model, probe)).toEqual([
      'video #0: convert h264→hevc (libx265 crf 24 yuv420p), deinterlace, crop to 1920x800 at 0,140, scale to 1280x534',
    ]);
    expect(filterNotes(undefined)).toEqual([]);
  });
});

describe('device targets and the encoded size', () => {
  it('lowestLevel: by H.264 macroblocks and HEVC luma samples; other codecs unchecked', () => {
    expect(lowestLevel('h264', { width: 1920, height: 1080 })).toBe(40);
    expect(lowestLevel('h264', { width: 3840, height: 2160 })).toBe(51);
    expect(lowestLevel('h264', { width: 7680, height: 4320 })).toBe(60);
    expect(lowestLevel('h264', { width: 640, height: 360 })).toBe(30);
    expect(lowestLevel('hevc', { width: 3840, height: 2160 })).toBe(150);
    expect(lowestLevel('hevc', { width: 7680, height: 4320 })).toBe(180);
    expect(lowestLevel('hevc', { width: 16384, height: 16384 })).toBe(Number.POSITIVE_INFINITY);
    expect(lowestLevel('av1', { width: 7680, height: 4320 })).toBeNull();
  });

  it('a converted stream is checked at the size it is encoded at', () => {
    const probe = probeOf([{ codec: 'h264', width: 7680, height: 4320 }]);
    const encode = { mode: 'convert' as const, codec: 'h264', encoder: 'libx264' };
    const full = withStream(modelFromProbe(probe), 0, encode).streams[0];
    expect(planIssues(full as never, probe, ['chrome']).map((i) => i.message)).toEqual([
      'Chrome (desktop) cannot play video #0: h264 7680x4320 (needs level 60, max 51)',
    ]);
    const scaled = withStream(modelFromProbe(probe), 0, {
      ...encode,
      videoFilters: { scale: { width: 3840, height: 2160 } },
    }).streams[0];
    expect(planIssues(scaled as never, probe, ['chrome'])).toEqual([]);
    // A copy keeps the probed level, which is checked as before.
    expect(planIssues(modelFromProbe(probe).streams[0] as never, probe, ['chrome'])).toEqual([]);
  });
});

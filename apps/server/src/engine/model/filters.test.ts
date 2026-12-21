import { describe, expect, it } from 'vitest';
import { probeOf, withStream } from '../testing/builders.ts';
import {
  cudaFilter,
  cudaFiltersNeeded,
  filteredSize,
  filterNotes,
  filterProblem,
  hasFilters,
  shownSize,
} from './filters.ts';
import { diffFromProbe, modelFromProbe } from './model.ts';
import { lowestLevel, planIssues } from './targets.ts';

describe('video filters', () => {
  it('hasFilters: only a deinterlace, a crop, a denoise or a scale counts', () => {
    expect(hasFilters(undefined)).toBe(false);
    expect(hasFilters({})).toBe(false);
    expect(hasFilters({ deinterlace: false })).toBe(false);
    expect(hasFilters({ deinterlace: true })).toBe(true);
    expect(hasFilters({ scale: { width: 2, height: 2 } })).toBe(true);
    expect(hasFilters({ denoise: 'light' })).toBe(true);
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
    expect(
      filterNotes({
        denoise: 'light',
        scale: { width: 1440, height: 1080 },
        upscaler: 'lanczos',
      }),
    ).toEqual(['denoise light', 'upscale to 1440x1080 (lanczos)']);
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

describe('the CUDA chain', () => {
  const HD = { width: 1920, height: 1080 };

  it('names the filters it uses, so the render can check this ffmpeg has them', () => {
    expect(cudaFiltersNeeded(undefined)).toEqual(['hwupload', 'scale_cuda']);
    expect(cudaFiltersNeeded({ deinterlace: true })).toEqual([
      'hwupload',
      'bwdif_cuda',
      'scale_cuda',
    ]);
    expect(cudaFiltersNeeded({ crop: { width: 2, height: 2, x: 0, y: 0 } })).toEqual([
      'hwupload',
      'crop',
      'setsar',
      'scale_cuda',
    ]);
    expect(cudaFiltersNeeded({ deinterlace: false, scale: { width: 2, height: 2 } })).toEqual([
      'hwupload',
      'scale_cuda',
    ]);
  });

  it('with nothing to change it only converts the format', () => {
    expect(cudaFilter(undefined, 'p010', HD)).toBe('hwupload,scale_cuda=format=p010');
    expect(cudaFilter({}, 'nv12', HD)).toBe('hwupload,scale_cuda=format=nv12');
  });

  /**
   * The sample aspect ratio after the chain, as ffmpeg works it out: setsar's factor, then
   * scale_cuda's sar × out_h × in_w / (out_w × in_h) with the uncropped input size.
   */
  function gpuSar(chain: string, sar: number, src: { width: number; height: number }): number {
    const fix = /setsar=r=sar\*(\d+)\/(\d+)/.exec(chain);
    const withFix = fix ? (sar * Number(fix[1])) / Number(fix[2]) : sar;
    const out = /scale_cuda=w=(\d+):h=(\d+)/.exec(chain);
    if (!out) throw new Error(`no output size in ${chain}`);
    const [w, h] = [Number(out[1]), Number(out[2])];
    return (withFix * h * src.width) / (w * src.height);
  }
  /** The CPU's: crop keeps the ratio, scale gives sar × out_h × crop_w / (out_w × crop_h). */
  const cpuSar = (
    sar: number,
    crop: { width: number; height: number },
    out: { width: number; height: number },
  ) => (sar * out.height * crop.width) / (out.width * crop.height);

  it.each([
    [{ width: 1920, height: 800, x: 0, y: 140 }, { width: 1280, height: 534 }, HD, 1],
    [{ width: 1916, height: 804, x: 2, y: 138 }, undefined, HD, 1],
    [
      { width: 3840, height: 1600, x: 0, y: 280 },
      { width: 1920, height: 800 },
      { width: 3840, height: 2160 },
      1,
    ],
    // An anamorphic DVD (720x480 shown 16:9).
    [
      { width: 704, height: 360, x: 8, y: 60 },
      { width: 640, height: 328 },
      { width: 720, height: 480 },
      32 / 27,
    ],
  ])('a crop of %o to %o keeps the aspect ratio the CPU path gives', (crop, scale, src, sar) => {
    const chain = cudaFilter({ crop, ...(scale ? { scale } : {}) }, 'nv12', src);
    const out = scale ?? crop;
    expect(gpuSar(chain, sar, src)).toBeCloseTo(cpuSar(sar, crop, out), 9);
  });

  it('the aspect factor is a reduced fraction of whole numbers (no float in the filter string)', () => {
    const chain = cudaFilter({ crop: { width: 1916, height: 804, x: 2, y: 138 } }, 'nv12', HD);
    expect(chain).toContain('setsar=r=sar*1437/1072:max=65535');
  });
});

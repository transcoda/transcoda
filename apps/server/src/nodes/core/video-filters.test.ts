import type { BuildContext } from '@transcoda/sdk';
import { describe, expect, it } from 'vitest';
import { probeOf } from '../../engine/testing/builders.ts';
import type { CoreTools, CropDetectResult } from '../core-tools.ts';
import { encodeVideo } from './actions.ts';
import { NodeHookError } from './stream-rules.ts';
import { build, buildCtx } from './testing.ts';
import {
  fitInside,
  fixedCrop,
  planUpscale,
  planVideoFilters,
  type VideoFilterSettings,
} from './video-filters.ts';

const OFF: VideoFilterSettings = {
  maxResolution: 'source',
  deinterlace: 'off',
  crop: 'off',
  cropTop: 0,
  cropBottom: 0,
  cropLeft: 0,
  cropRight: 0,
  upscaleTo: 'off',
  upscaleMethod: 'lanczos',
  denoise: 'off',
};

const uhd = probeOf([{ codec: 'h264', width: 3840, height: 2160, default: true }]);
const interlaced = probeOf([{ codec: 'mpeg2video', width: 720, height: 576, interlaced: true }]);

/** Engine tools whose crop detection answers `r` and counts its calls. */
function tools(r: CropDetectResult): CoreTools & { asked: number[] } {
  const asked: number[] = [];
  return {
    asked,
    checkSource: async () => ({ kind: 'ok', warnings: [] }),
    alreadyProcessed: async () => ({ processed: false, reason: '', findings: {} }),
    detectCrop: async (index) => {
      asked.push(index);
      return r;
    },
  };
}

const withCore = (ctx: BuildContext, core: CoreTools) => ({ ...ctx, core }) as BuildContext;

describe('fitInside', () => {
  it('scales down into the box, keeping the shape, with even sides', () => {
    expect(fitInside({ width: 3840, height: 2160 }, { width: 1920, height: 1080 })).toEqual({
      width: 1920,
      height: 1080,
    });
    // 2.39:1 scope: the width decides.
    expect(fitInside({ width: 3840, height: 1606 }, { width: 1920, height: 1080 })).toEqual({
      width: 1920,
      height: 804,
    });
    // 4:3: the height decides.
    expect(fitInside({ width: 1440, height: 1080 }, { width: 1280, height: 720 })).toEqual({
      width: 960,
      height: 720,
    });
  });

  it('never scales up, and leaves a picture that already fits alone', () => {
    expect(fitInside({ width: 1280, height: 720 }, { width: 1920, height: 1080 })).toBeNull();
    expect(fitInside({ width: 1920, height: 1080 }, { width: 1920, height: 1080 })).toBeNull();
  });

  it('a portrait picture fits the box turned on its side', () => {
    expect(fitInside({ width: 2160, height: 3840 }, { width: 1920, height: 1080 })).toEqual({
      width: 1080,
      height: 1920,
    });
  });
});

describe('fixedCrop', () => {
  it('removes the set pixels, each side rounded down to even', () => {
    expect(
      fixedCrop({ ...OFF, cropTop: 141, cropBottom: 140 }, { width: 1920, height: 1080 }),
    ).toEqual({ width: 1920, height: 800, x: 0, y: 140 });
    expect(
      fixedCrop({ ...OFF, cropLeft: 240, cropRight: 240 }, { width: 1920, height: 1080 }),
    ).toEqual({ width: 1440, height: 1080, x: 240, y: 0 });
  });

  it('nothing set: no crop; a crop that leaves no picture fails the step', () => {
    expect(fixedCrop(OFF, { width: 1920, height: 1080 })).toBeNull();
    expect(() =>
      fixedCrop({ ...OFF, cropTop: 540, cropBottom: 540 }, { width: 1920, height: 1080 }),
    ).toThrow(NodeHookError);
  });
});

describe('planUpscale', () => {
  const square = {};
  const ntsc43 = { sampleAspectRatio: { num: 8, den: 9 } };
  const ntsc169 = { sampleAspectRatio: { num: 32, den: 27 } };
  const box1080 = { width: 1920, height: 1080 };

  it('4:3 SD fills the 1080p box by its height, with square pixels', () => {
    expect(planUpscale({ width: 720, height: 480 }, ntsc43, box1080)).toEqual({
      scale: { width: 1440, height: 1080 },
    });
    expect(planUpscale({ width: 640, height: 480 }, square, box1080)).toEqual({
      scale: { width: 1440, height: 1080 },
    });
  });

  it('an anamorphic 16:9 source is shown at its shape, so it fills the whole box', () => {
    expect(planUpscale({ width: 720, height: 480 }, ntsc169, box1080)).toEqual({
      scale: { width: 1920, height: 1080 },
    });
    // PAL 16:9 (64:45).
    expect(
      planUpscale(
        { width: 720, height: 576 },
        { sampleAspectRatio: { num: 64, den: 45 } },
        box1080,
      ),
    ).toEqual({ scale: { width: 1920, height: 1080 } });
  });

  it('a cropped picture keeps its own shape: 2.39:1 inside 16:9 fills the width', () => {
    expect(planUpscale({ width: 720, height: 300 }, square, box1080)).toEqual({
      scale: { width: 1920, height: 800 },
    });
  });

  it('upscales by 1.3× or more; less is left alone, and says why', () => {
    expect(planUpscale({ width: 1280, height: 720 }, square, box1080)).toEqual({
      scale: { width: 1920, height: 1080 },
    });
    expect(planUpscale({ width: 1600, height: 900 }, square, box1080)).toEqual({
      skip: '1600x900 is within 1.3× of 1920x1080 → not upscaled',
    });
    expect(planUpscale({ width: 3840, height: 2160 }, square, box1080)).toEqual({
      skip: '3840x2160 is larger than 1920x1080 → not upscaled',
    });
  });

  it('a portrait picture fills the box turned on its side; a turned SAR turns with it', () => {
    expect(planUpscale({ width: 480, height: 640 }, square, box1080)).toEqual({
      scale: { width: 1080, height: 1440 },
    });
    // Stored 720x480 at 8:9, turned upright: 480x720 whose pixels are 9:8.
    expect(planUpscale({ width: 480, height: 720 }, { ...ntsc43, rotation: 90 }, box1080)).toEqual({
      scale: { width: 1080, height: 1440 },
    });
  });

  it('never leaves the box, rounding included', () => {
    // 853.33 wide at 2.25× is 1920.
    const r = planUpscale({ width: 854, height: 480 }, square, box1080);
    expect(r).toEqual({ scale: { width: 1920, height: 1080 } });
  });
});

describe('planVideoFilters', () => {
  it('off: no filters and nothing to say', async () => {
    expect(await planVideoFilters(OFF, uhd.streams[0], undefined)).toEqual({
      filters: undefined,
      notes: [],
    });
  });

  it('deinterlace auto reads the probe; always deinterlaces whatever it says', async () => {
    const auto = { ...OFF, deinterlace: 'auto' as const };
    expect((await planVideoFilters(auto, interlaced.streams[0], undefined)).filters).toEqual({
      deinterlace: true,
    });
    expect((await planVideoFilters(auto, uhd.streams[0], undefined)).filters).toBeUndefined();
    const always = { ...OFF, deinterlace: 'always' as const };
    expect((await planVideoFilters(always, uhd.streams[0], undefined)).filters).toEqual({
      deinterlace: true,
    });
  });

  it('auto crop asks the engine, then the scale fits the cropped picture', async () => {
    const core = tools({ kind: 'found', crop: { width: 3840, height: 1600, x: 0, y: 280 } });
    const r = await planVideoFilters(
      { ...OFF, crop: 'auto', maxResolution: '1080p' },
      uhd.streams[0],
      core,
    );
    expect(core.asked).toEqual([0]);
    expect(r.filters).toEqual({
      crop: { width: 3840, height: 1600, x: 0, y: 280 },
      scale: { width: 1920, height: 800 },
    });
    expect(r.notes).toEqual([
      'black bars → crop to 3840x1600 at 0,280',
      '3840x1600 → scale to 1920x800',
    ]);
  });

  it('auto crop: no bars is said; a detection that cannot read the file fails, retryable', async () => {
    const none = await planVideoFilters(
      { ...OFF, crop: 'auto' },
      uhd.streams[0],
      tools({ kind: 'none' }),
    );
    expect(none).toEqual({ filters: undefined, notes: ['no black bars found'] });
    await expect(
      planVideoFilters(
        { ...OFF, crop: 'auto' },
        uhd.streams[0],
        tools({ kind: 'error', message: 'read error' }),
      ),
    ).rejects.toMatchObject({ message: 'crop detection failed: read error', retryable: true });
    await expect(
      planVideoFilters({ ...OFF, crop: 'auto' }, uhd.streams[0], undefined),
    ).rejects.toThrow('crop detection is not available here');
  });

  it('a rotated source is sized as it is shown', async () => {
    const phone = probeOf([{ codec: 'h264', width: 1920, height: 1080, rotation: -90 }]);
    const r = await planVideoFilters(
      { ...OFF, maxResolution: '720p' },
      phone.streams[0],
      undefined,
    );
    expect(r.filters).toEqual({ scale: { width: 720, height: 1280 } });
  });

  it('an unknown size is not cropped or scaled, and says so', async () => {
    const unknown = probeOf([{ codec: 'h264' }]);
    const r = await planVideoFilters(
      { ...OFF, maxResolution: '720p', deinterlace: 'always' },
      unknown.streams[0],
      undefined,
    );
    expect(r).toEqual({
      filters: { deinterlace: true },
      notes: ['deinterlace', 'video size unknown → not cropped or scaled'],
    });
  });
});

describe('planVideoFilters: Upscale to', () => {
  const dvd = probeOf([
    { codec: 'mpeg2video', width: 720, height: 480, sampleAspectRatio: { num: 8, den: 9 } },
  ]);

  it('plans the upscale with its method and the denoise before it', async () => {
    const r = await planVideoFilters(
      { ...OFF, upscaleTo: '1080p', denoise: 'medium' },
      dvd.streams[0],
      undefined,
    );
    expect(r).toEqual({
      filters: { denoise: 'medium', scale: { width: 1440, height: 1080 }, upscaler: 'lanczos' },
      notes: ['denoise medium', '720x480 → upscale to 1440x1080 (lanczos)'],
    });
  });

  it('plans a shader upscale with its method; the render runs it', async () => {
    const r = await planVideoFilters(
      { ...OFF, upscaleTo: '1080p', upscaleMethod: 'anime4k' },
      dvd.streams[0],
      undefined,
    );
    expect(r).toEqual({
      filters: { scale: { width: 1440, height: 1080 }, upscaler: 'anime4k' },
      notes: ['720x480 → upscale to 1440x1080 (anime4k)'],
    });
  });

  it('no upscale: no denoise either, and the note says why', async () => {
    const r = await planVideoFilters(
      { ...OFF, upscaleTo: '720p', denoise: 'light' },
      uhd.streams[0],
      undefined,
    );
    expect(r).toEqual({
      filters: undefined,
      notes: ['3840x2160 is larger than 1280x720 → not upscaled'],
    });
  });

  it('Max resolution wins: a larger upscale box is cut to its box', async () => {
    const r = await planVideoFilters(
      { ...OFF, upscaleTo: '2160p', maxResolution: '1080p' },
      dvd.streams[0],
      undefined,
    );
    expect(r.filters).toEqual({ scale: { width: 1440, height: 1080 }, upscaler: 'lanczos' });
    expect(r.notes).toEqual([
      'upscale to 2160p capped at max resolution 1080p',
      '720x480 → upscale to 1440x1080 (lanczos)',
    ]);
  });

  it('a picture Max resolution scales down is never upscaled', async () => {
    const r = await planVideoFilters(
      { ...OFF, upscaleTo: '1080p', maxResolution: '720p' },
      uhd.streams[0],
      undefined,
    );
    expect(r.filters).toEqual({ scale: { width: 1280, height: 720 } });
  });

  it('upscales the cropped picture', async () => {
    const r = await planVideoFilters(
      { ...OFF, crop: 'fixed', cropTop: 60, cropBottom: 60, upscaleTo: '1080p' },
      probeOf([{ codec: 'mpeg2video', width: 720, height: 480 }]).streams[0],
      undefined,
    );
    expect(r.filters).toEqual({
      crop: { width: 720, height: 360, x: 0, y: 60 },
      scale: { width: 1920, height: 960 },
      upscaler: 'lanczos',
    });
  });

  it('an unknown size is not upscaled, and says so', async () => {
    const r = await planVideoFilters(
      { ...OFF, upscaleTo: '1080p' },
      probeOf([{ codec: 'h264' }]).streams[0],
      undefined,
    );
    expect(r).toEqual({
      filters: undefined,
      notes: ['video size unknown → not cropped or scaled'],
    });
  });
});

describe('Encode video with picture settings', () => {
  it('Upscale to encodes an SD copy, and is off by default', async () => {
    const sd = probeOf([{ codec: 'hevc', width: 720, height: 480 }]);
    const off = await build(encodeVideo, buildCtx(sd));
    expect(off.model.streams[0]?.mode).toBe('copy');
    const { model, reason } = await build(encodeVideo, buildCtx(sd), {
      encoder: 'libx265',
      upscaleTo: '1080p',
    });
    expect(model.streams[0]).toMatchObject({
      mode: 'convert',
      videoFilters: { scale: { width: 1620, height: 1080 }, upscaler: 'lanczos' },
    });
    expect(reason).toMatch(/; 720x480 → upscale to 1620x1080 \(lanczos\)$/);
  });

  it('puts the filters on the converted stream and names them in the reason', async () => {
    const { model, reason } = await build(encodeVideo, buildCtx(uhd), {
      skipIf: 'never',
      encoder: 'libx265',
      maxResolution: '1080p',
    });
    expect(model.streams[0]).toMatchObject({
      mode: 'convert',
      codec: 'hevc',
      videoFilters: { scale: { width: 1920, height: 1080 } },
    });
    expect(reason).toMatch(
      /^video h264 → hevc \(libx265 crf 24 .*\); 3840x2160 → scale to 1920x1080$/,
    );
  });

  it('a picture change encodes even when the skip rule would copy', async () => {
    const hevc = probeOf([{ codec: 'hevc', width: 3840, height: 2160 }]);
    const copied = await build(encodeVideo, buildCtx(hevc));
    expect(copied.model.streams[0]?.mode).toBe('copy');
    const scaled = await build(encodeVideo, buildCtx(hevc), { maxResolution: '1080p' });
    expect(scaled.model.streams[0]).toMatchObject({ mode: 'convert', codec: 'hevc' });
    // Nothing to change: the skip rule stands.
    const fits = await build(encodeVideo, buildCtx(hevc), { maxResolution: '2160p' });
    expect([fits.model.streams[0]?.mode, fits.reason]).toEqual([
      'copy',
      'video already hevc → copy',
    ]);
  });

  it('auto crop runs the detection once per video stream, and the plan carries the crop', async () => {
    const core = tools({ kind: 'found', crop: { width: 3840, height: 1600, x: 0, y: 280 } });
    const { model, reason } = await build(encodeVideo, withCore(buildCtx(uhd), core), {
      crop: 'auto',
    });
    expect(core.asked).toEqual([0]);
    expect(model.streams[0]?.videoFilters).toEqual({
      crop: { width: 3840, height: 1600, x: 0, y: 280 },
    });
    expect(reason).toContain('black bars → crop to 3840x1600 at 0,280');
  });

  it('a stream that stays a copy carries no filters', async () => {
    const hevc = probeOf([{ codec: 'hevc', width: 1920, height: 1080 }]);
    const { model } = await build(encodeVideo, buildCtx(hevc), { deinterlace: 'auto' });
    expect(model.streams[0]?.mode).toBe('copy');
    expect(model.streams[0]?.videoFilters).toBeUndefined();
  });

  it('the device-targets check sees the scaled size: 8K HEVC fails Android TV unless scaled', async () => {
    const eightK = probeOf([{ codec: 'h264', width: 7680, height: 4320 }]);
    await expect(
      build(encodeVideo, buildCtx(eightK), { skipIf: 'never', targets: ['android-tv'] }),
    ).rejects.toThrow(
      /Android TV .* cannot play video #0: hevc 7680x4320 \(needs level 180, max 153\)/,
    );
    const ok = await build(encodeVideo, buildCtx(eightK), {
      skipIf: 'never',
      targets: ['android-tv'],
      maxResolution: '2160p',
    });
    expect(ok.model.streams[0]?.videoFilters).toEqual({ scale: { width: 3840, height: 2160 } });
  });
});

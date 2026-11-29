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

describe('Encode video with picture settings', () => {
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

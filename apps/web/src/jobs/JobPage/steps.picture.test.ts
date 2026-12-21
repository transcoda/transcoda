// The Encode video step's after side with the picture changes the trace carries (#330), and the
// rate of its VMAF mode, before and after the quality search.
import type { TraceChanges } from '@transcoda/shared';
import { describe, expect, it } from 'vitest';
import type { Decision } from '../../editor/trace/trace-overlay.ts';
import { type StepContext, steps } from './steps.ts';

type Converted = TraceChanges['converted'][number];

const CTX: StepContext = {
  dryRun: true,
  state: 'dry_run',
  probe: null,
  libraryName: 'Movies',
  workflowId: 'w1',
  dependsOnSize: false,
  replacedTo: null,
};

const video = (over: Partial<Converted> = {}): Converted => ({
  index: 0,
  type: 'video',
  codec: 'h264',
  language: null,
  forced: false,
  from: 'hevc',
  encoder: 'libx264',
  quality: 23,
  preset: null,
  bitrateKbps: null,
  channels: null,
  pixelFormat: 'yuv420p',
  ...over,
});

function encodeStep(converted: Converted, ctx: Partial<StepContext> = {}) {
  const d: Decision = {
    key: '1',
    attempt: 1,
    depth: 0,
    title: 'Encode video',
    reason: '',
    findings: {},
    nodeId: 'ev',
    workflowPath: [],
    kind: 'action',
    type: 'core:encode-video',
    settings: {},
    phase: 'build',
    changes: {
      dropped: [],
      added: [],
      converted: [converted],
      defaults: [],
      reordered: false,
      other: false,
    },
    within: null,
    plugin: false,
    port: 'file',
    branch: null,
    untaken: false,
    waited: false,
    took: null,
    skippedBy: null,
  };
  const [s] = steps([d], { ...CTX, ...ctx });
  if (!s) throw new Error('no step');
  return s;
}

describe('steps: Encode video with picture changes', () => {
  it('the after side names the output size, and that it was deinterlaced and cropped', () => {
    const s = encodeStep(
      video({
        videoFilters: {
          deinterlace: true,
          crop: { width: 1920, height: 800, x: 0, y: 140 },
          scale: { width: 1280, height: 534 },
        },
      }),
    );
    expect(s.detail).toMatchObject({
      after: 'H.264 8-bit, 534p, libx264, CRF 23, deinterlaced, cropped',
    });
  });

  it('a scale alone gives the size; a crop alone gives its height', () => {
    expect(
      encodeStep(video({ videoFilters: { scale: { width: 1920, height: 1080 } } })).detail,
    ).toMatchObject({ after: 'H.264 8-bit, 1080p, libx264, CRF 23' });
    expect(
      encodeStep(video({ videoFilters: { crop: { width: 1920, height: 800, x: 0, y: 140 } } }))
        .detail,
    ).toMatchObject({ after: 'H.264 8-bit, 800p, libx264, CRF 23, cropped' });
    expect(encodeStep(video({ videoFilters: { deinterlace: true } })).detail).toMatchObject({
      after: 'H.264 8-bit, libx264, CRF 23, deinterlaced',
    });
  });

  it('an upscale says so in the sentence; the after side names the denoise and the method', () => {
    const s = encodeStep(
      video({
        videoFilters: {
          denoise: 'medium',
          scale: { width: 1440, height: 1080 },
          upscaler: 'lanczos',
        },
      }),
    );
    expect(s.sentence).toBe(
      'Video is upscaled to 1080p and re-encoded to H.264 in software (libx264, CRF 23)',
    );
    expect(s.detail).toMatchObject({
      after: 'H.264 8-bit, 1080p, libx264, CRF 23, denoised (medium), upscaled (lanczos)',
    });
  });

  it('a shader upscale names the shader in the sentence and on the after side', () => {
    const s = encodeStep(
      video({ videoFilters: { scale: { width: 1440, height: 1080 }, upscaler: 'fsrcnnx' } }),
    );
    expect(s.sentence).toBe(
      'Video is upscaled to 1080p with FSRCNNX and re-encoded to H.264 in software (libx264, CRF 23)',
    );
    expect(s.detail).toMatchObject({
      after: 'H.264 8-bit, 1080p, libx264, CRF 23, upscaled (FSRCNNX)',
    });
    const anime = encodeStep(
      video({ videoFilters: { scale: { width: 1920, height: 1080 }, upscaler: 'anime4k' } }),
    );
    expect(anime.sentence).toMatch(/^Video is upscaled to 1080p with Anime4K and re-encoded/);
  });

  it('a trace without picture changes reads as before', () => {
    expect(encodeStep(video()).detail).toMatchObject({ after: 'H.264 8-bit, libx264, CRF 23' });
  });
});

describe('steps: Encode video in VMAF mode', () => {
  const target = video({ quality: null, targetVmaf: 95, bitrateKbps: 5000 });

  it('a plan says the quality is decided while encoding', () => {
    expect(encodeStep(target).detail).toMatchObject({
      after: 'H.264 8-bit, libx264, VMAF 95, at most 5.0 Mb/s, quality decided while encoding',
    });
    const plan = {
      encoder: 'libx264',
      quality: 'VMAF 95',
      kbps: null,
      channels: null,
      bitDepth: 8,
    };
    expect(encodeStep(target, { videoConversion: plan }).detail).toMatchObject({
      after: 'H.264 8-bit, libx264, VMAF 95, at most 5.0 Mb/s, quality decided while encoding',
    });
  });

  it('after the search it names the quality found, from the plan', () => {
    const ran = { encoder: 'libx264', quality: 'CRF 27', kbps: null, channels: null, bitDepth: 8 };
    const s = encodeStep(target, { dryRun: false, state: 'done', videoConversion: ran });
    expect(s.detail).toMatchObject({
      after: 'H.264 8-bit, libx264, CRF 27 for VMAF 95, at most 5.0 Mb/s',
    });
  });
});

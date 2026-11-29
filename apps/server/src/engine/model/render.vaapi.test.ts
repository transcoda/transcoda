// renderArgs for VA-API encodes (hevc_vaapi, h264_vaapi, av1_vaapi): the device, GPU frames or the
// upload after a CPU decode, the picture changes, the formats and the fallbacks. There is no VA-API
// device in CI; render.vaapi.real.test.ts checks these chains against the real ffmpeg.
import type { BuildModel, VideoFilters } from '@transcoda/sdk';
import { describe, expect, it } from 'vitest';
import { probeOf, withStream } from '../testing/builders.ts';
import { modelFromProbe } from './model.ts';
import { RenderError, type RenderInput, renderArgs } from './render.ts';

/** What the bundled jellyfin-ffmpeg has. */
const VAAPI_FILTERS = [
  'scale',
  'bwdif',
  'crop',
  'setsar',
  'format',
  'hwupload',
  'scale_vaapi',
  'deinterlace_vaapi',
];
const source = probeOf([
  { type: 'video', codec: 'h264', default: true, width: 1920, height: 1080 },
  { type: 'audio', codec: 'aac', language: 'eng', default: true },
]);
const ALL: VideoFilters = {
  deinterlace: true,
  crop: { width: 1920, height: 800, x: 0, y: 140 },
  scale: { width: 1280, height: 534 },
};
const CPU_CHAIN =
  'bwdif=mode=send_frame:parity=auto:deint=all,crop=w=1920:h=800:x=0:y=140,scale=w=1280:h=534';
const NODE = '/dev/dri/renderD129';

function encode(
  encoder: string,
  pixelFormat: string | null,
  videoFilters?: VideoFilters,
  codec: 'hevc' | 'h264' | 'av1' = 'hevc',
): BuildModel {
  return withStream(modelFromProbe(source), 0, {
    mode: 'convert',
    codec,
    encoder,
    quality: 24,
    pixelFormat,
    ...(videoFilters ? { videoFilters } : {}),
  });
}

/** The AMD render input: its render node, the VA-API filters, the probed source; `drop` leaves fields out. */
function amd(
  extra: Partial<RenderInput> = {},
  ...drop: ('device' | 'filters' | 'sourceStreams')[]
): Partial<RenderInput> {
  const r: Partial<RenderInput> = {
    device: { kind: 'vaapi', renderNode: NODE },
    filters: VAAPI_FILTERS,
    sourceStreams: source.streams,
    ...extra,
  };
  for (const k of drop) delete r[k];
  return r;
}

function render(model: BuildModel, extra: Partial<RenderInput> = {}): string[] {
  return renderArgs({ model, input: '/lib/a.mkv', output: '/tc/j/out.mkv', ...extra });
}

const after = (args: string[], flag: string) => {
  const i = args.indexOf(flag);
  return i === -1 ? undefined : args[i + 1];
};
/** The ffmpeg args before `-i`, after the fixed head. */
const deviceArgs = (args: string[]) => args.slice(args.indexOf('pipe:1') + 1, args.indexOf('-i'));

const OPEN = ['-init_hw_device', `vaapi=va:${NODE}`, '-filter_hw_device', 'va'];
const DECODE = ['-hwaccel', 'vaapi', '-hwaccel_output_format', 'vaapi', '-hwaccel_device', 'va'];
const DEINT = 'deinterlace_vaapi=rate=frame';

describe('renderArgs: VA-API with GPU frames', () => {
  it('opens the GPU render node, decodes into VA-API surfaces, every change on the GPU', () => {
    const args = render(encode('hevc_vaapi', 'yuv420p', ALL), amd());
    expect(deviceArgs(args)).toEqual([...OPEN, ...DECODE]);
    expect(after(args, '-filter:0')).toBe(
      `hwupload,${DEINT},crop=w=1920:h=800:x=0:y=140,setsar=r=sar*27/20:max=65535,scale_vaapi=w=1280:h=534:format=nv12`,
    );
    expect(args).not.toContain('-pix_fmt:0');
  });

  it('without picture changes scale_vaapi still converts the format', () => {
    const args = render(encode('hevc_vaapi', 'yuv420p'), amd());
    expect(deviceArgs(args)).toEqual([...OPEN, ...DECODE]);
    expect(after(args, '-filter:0')).toBe('hwupload,scale_vaapi=format=nv12');
  });

  it('10-bit output is p010 on the GPU (yuv420p10le and p010le alike)', () => {
    for (const pf of ['yuv420p10le', 'p010le']) {
      const args = render(encode('hevc_vaapi', pf, { scale: { width: 1280, height: 720 } }), amd());
      expect(after(args, '-filter:0')).toBe('hwupload,scale_vaapi=w=1280:h=720:format=p010');
    }
  });

  it('each change alone', () => {
    const chain = (f: VideoFilters) =>
      after(render(encode('hevc_vaapi', 'nv12', f), amd()), '-filter:0');
    expect(chain({ deinterlace: true })).toBe(`hwupload,${DEINT},scale_vaapi=format=nv12`);
    expect(chain({ scale: { width: 1280, height: 720 } })).toBe(
      'hwupload,scale_vaapi=w=1280:h=720:format=nv12',
    );
    // The crop marks the frame's crop fields; scale_vaapi reads that rectangle, so it names its size.
    expect(chain({ crop: { width: 1920, height: 816, x: 0, y: 132 } })).toBe(
      'hwupload,crop=w=1920:h=816:x=0:y=132,setsar=r=sar*45/34:max=65535,scale_vaapi=w=1920:h=816:format=nv12',
    );
    expect(chain({ crop: { width: 960, height: 540, x: 480, y: 270 } })).toBe(
      'hwupload,crop=w=960:h=540:x=480:y=270,scale_vaapi=w=960:h=540:format=nv12',
    );
  });

  it('h264_vaapi and av1_vaapi take the same path', () => {
    for (const [encoder, codec] of [
      ['h264_vaapi', 'h264'],
      ['av1_vaapi', 'av1'],
    ] as const) {
      const args = render(encode(encoder, 'yuv420p', ALL, codec), amd());
      expect(deviceArgs(args)).toEqual([...OPEN, ...DECODE]);
      expect(after(args, '-c:0')).toBe(encoder);
      expect(after(args, '-filter:0')).toMatch(/^hwupload,.*scale_vaapi=w=1280:h=534:format=nv12$/);
    }
  });

  it('an Intel render node (QSV device) serves a VA-API encode too', () => {
    const args = render(
      encode('hevc_vaapi', 'yuv420p'),
      amd({ device: { kind: 'qsv', renderNode: '/dev/dri/renderD128' } }),
    );
    expect(deviceArgs(args).slice(0, 2)).toEqual([
      '-init_hw_device',
      'vaapi=va:/dev/dri/renderD128',
    ]);
  });

  it("no GPU named (or a CUDA one): ffmpeg's default VA-API device", () => {
    for (const r of [amd({}, 'device'), amd({ device: { kind: 'cuda', index: 0 } })]) {
      const args = render(encode('hevc_vaapi', 'yuv420p'), r);
      expect(deviceArgs(args)).toEqual([
        '-init_hw_device',
        'vaapi=va',
        ...OPEN.slice(2),
        ...DECODE,
      ]);
      expect(args).not.toContain('-gpu:0');
    }
  });

  it('a second VA-API video converts on the GPU too', () => {
    const two = probeOf([
      { type: 'video', codec: 'h264', default: true, width: 1920, height: 1080 },
      { type: 'video', codec: 'h264', width: 1280, height: 720 },
    ]);
    let model = modelFromProbe(two);
    for (const i of [0, 1]) {
      model = withStream(model, i, {
        mode: 'convert',
        codec: 'hevc',
        encoder: 'hevc_vaapi',
        pixelFormat: 'yuv420p',
        ...(i === 0 ? { videoFilters: { scale: { width: 1280, height: 720 } } } : {}),
      });
    }
    const args = render(model, amd({ sourceStreams: two.streams }));
    expect(args).toContain('-hwaccel_output_format');
    expect(after(args, '-filter:0')).toBe('hwupload,scale_vaapi=w=1280:h=720:format=nv12');
    expect(after(args, '-filter:1')).toBe('hwupload,scale_vaapi=format=nv12');
  });
});

describe('renderArgs: VA-API with a CPU decode and an upload (fallbacks)', () => {
  /** The CPU path: the device opened for the upload only, no GPU decode, the upload chain. */
  const onCpu = (args: string[]) =>
    !args.includes('-hwaccel') &&
    args.includes('-filter_hw_device') &&
    !args.includes('-pix_fmt:0') &&
    (after(args, '-filter:0') ?? '').endsWith('hwupload') &&
    !(after(args, '-filter:0') ?? '').includes('_vaapi');

  it('the retry without GPU decode: CPU filters, the format, then the upload', () => {
    const args = render(encode('hevc_vaapi', 'yuv420p', ALL), amd({ gpuDecode: false }));
    expect(deviceArgs(args)).toEqual(OPEN);
    expect(after(args, '-filter:0')).toBe(`${CPU_CHAIN},format=nv12,hwupload`);
    expect(onCpu(args)).toBe(true);
  });

  it('10-bit uploads as p010; no picture change uploads only', () => {
    const args = render(encode('hevc_vaapi', 'yuv420p10le'), amd({ gpuDecode: false }));
    expect(after(args, '-filter:0')).toBe('format=p010,hwupload');
  });

  it('a pixel format left to the source: the upload picks one the device takes', () => {
    const args = render(encode('hevc_vaapi', null, { deinterlace: true }), amd());
    expect(after(args, '-filter:0')).toBe('bwdif=mode=send_frame:parity=auto:deint=all,hwupload');
    expect(onCpu(args)).toBe(true);
  });

  it('a filter this ffmpeg lacks', () => {
    for (const missing of ['scale_vaapi', 'hwupload', 'deinterlace_vaapi', 'setsar']) {
      const filters = VAAPI_FILTERS.filter((f) => f !== missing);
      expect(onCpu(render(encode('hevc_vaapi', 'nv12', ALL), amd({ filters })))).toBe(true);
    }
    // deinterlace_vaapi only matters when deinterlacing.
    const filters = VAAPI_FILTERS.filter((f) => f !== 'deinterlace_vaapi');
    const scaleOnly = encode('hevc_vaapi', 'nv12', { scale: { width: 1280, height: 720 } });
    expect(onCpu(render(scaleOnly, amd({ filters })))).toBe(false);
  });

  it('an unknown filter list or unknown source streams', () => {
    expect(onCpu(render(encode('hevc_vaapi', 'nv12', ALL), amd({}, 'filters')))).toBe(true);
    expect(onCpu(render(encode('hevc_vaapi', 'nv12', ALL), amd({}, 'sourceStreams')))).toBe(true);
  });

  it('a crop scaled back to the source size: scale_vaapi would pass the frame through, so the CPU crops', () => {
    const f = {
      crop: { width: 1920, height: 800, x: 0, y: 140 },
      scale: { width: 1920, height: 1080 },
    };
    const args = render(encode('hevc_vaapi', 'nv12', f), amd());
    expect(onCpu(args)).toBe(true);
    expect(after(args, '-filter:0')).toBe(
      'crop=w=1920:h=800:x=0:y=140,scale=w=1920:h=1080,format=nv12,hwupload',
    );
    // A scale alone to the source size changes nothing, so the GPU path stays.
    const same = encode('hevc_vaapi', 'nv12', { scale: { width: 1920, height: 1080 } });
    expect(onCpu(render(same, amd()))).toBe(false);
  });

  it('a source of unknown size, or a rotated one (GPU frames are never turned upright)', () => {
    const unknown = probeOf([{ type: 'video', codec: 'h264', default: true }]);
    const rotated = probeOf([
      { type: 'video', codec: 'h264', default: true, width: 1920, height: 1080, rotation: -90 },
    ]);
    for (const p of [unknown, rotated]) {
      const args = render(encode('hevc_vaapi', 'nv12'), amd({ sourceStreams: p.streams }));
      expect(onCpu(args)).toBe(true);
      expect(after(args, '-filter:0')).toBe('format=nv12,hwupload');
    }
  });

  it('another converted video stream that is not VA-API: its frames must stay in system memory', () => {
    const two = probeOf([
      { type: 'video', codec: 'h264', default: true, width: 1920, height: 1080 },
      { type: 'video', codec: 'h264', width: 1280, height: 720 },
    ]);
    let model = withStream(modelFromProbe(two), 0, {
      mode: 'convert',
      codec: 'hevc',
      encoder: 'hevc_vaapi',
      pixelFormat: 'yuv420p',
    });
    model = withStream(model, 1, {
      mode: 'convert',
      codec: 'hevc',
      encoder: 'libx265',
      pixelFormat: 'yuv420p',
    });
    const args = render(model, amd({ sourceStreams: two.streams }));
    expect(onCpu(args)).toBe(true);
    expect(after(args, '-pix_fmt:1')).toBe('yuv420p');
    expect(after(args, '-filter:1')).toBeUndefined();
  });
});

describe('renderArgs: VA-API refusals and what the model owns', () => {
  it('a pixel format VA-API cannot encode is a RenderError (it would fail on any GPU)', () => {
    for (const pf of ['yuv444p', 'yuv420p12le', 'yuv422p10le']) {
      expect(() => render(encode('hevc_vaapi', pf), amd())).toThrow(
        new RenderError(`video #0: hevc_vaapi encodes 8- or 10-bit 4:2:0 only, not ${pf}`),
      );
    }
  });

  it('VA-API cannot share an encode with NVENC or QSV', () => {
    const two = probeOf([
      { type: 'video', codec: 'h264', default: true, width: 1920, height: 1080 },
      { type: 'video', codec: 'h264', width: 1280, height: 720 },
    ]);
    for (const other of ['hevc_nvenc', 'hevc_qsv']) {
      let model = withStream(modelFromProbe(two), 0, {
        mode: 'convert',
        codec: 'hevc',
        encoder: 'hevc_vaapi',
        pixelFormat: 'yuv420p',
      });
      model = withStream(model, 1, {
        mode: 'convert',
        codec: 'hevc',
        encoder: other,
        pixelFormat: 'yuv420p',
      });
      expect(() => render(model, amd({ sourceStreams: two.streams }))).toThrow(
        new RenderError('a VA-API encode cannot share the encode with NVENC or QSV'),
      );
    }
  });

  it("a model with its own device setup keeps it: no device, upload or decode of the render's", () => {
    for (const own of [
      ['-vaapi_device', '/dev/dri/renderD128'],
      ['-init_hw_device', 'vaapi=x:/dev/dri/renderD128'],
      ['-hwaccel', 'vaapi'],
    ]) {
      const model = { ...encode('hevc_vaapi', 'nv12', ALL), globalArgs: own };
      const args = render(model, amd());
      expect(deviceArgs(args)).toEqual(own);
      expect(after(args, '-filter:0')).toBe(CPU_CHAIN);
      expect(after(args, '-pix_fmt:0')).toBe('nv12');
    }
  });

  it('a copied video stream with a VA-API encoder named nowhere opens no device', () => {
    const args = render(modelFromProbe(source), amd());
    expect(deviceArgs(args)).toEqual([]);
  });
});

describe('renderArgs: VA-API rate control and profiles', () => {
  /** The flags between the encoder and its filter. */
  const rate = (encoder: string, quality: number | null, kbps: number | null, profile?: string) => {
    const model = withStream(modelFromProbe(source), 0, {
      mode: 'convert',
      codec: encoder.startsWith('av1') ? 'av1' : encoder.startsWith('h264') ? 'h264' : 'hevc',
      encoder,
      quality,
      bitrateKbps: kbps,
      preset: 'medium',
      pixelFormat: profile === 'main10' ? 'yuv420p10le' : 'yuv420p',
      profile: profile ?? null,
    });
    const args = render(model, amd());
    return args.slice(args.indexOf('-c:0') + 2, args.indexOf('-filter:0'));
  };

  it('H.264 and HEVC: quality is CQP at that QP; no preset (VA-API has none)', () => {
    expect(rate('hevc_vaapi', 24, null)).toEqual(['-rc_mode:0', 'CQP', '-qp:0', '24']);
    expect(rate('h264_vaapi', 21, null)).toEqual(['-rc_mode:0', 'CQP', '-qp:0', '21']);
  });

  it('a bitrate alone leaves the mode to the driver (AVBR, VBR, CBR)', () => {
    expect(rate('hevc_vaapi', null, 4000)).toEqual(['-b:0', '4000k']);
    expect(rate('av1_vaapi', null, 4000)).toEqual(['-b:0', '4000k']);
  });

  it('capped quality: QVBR with the target 1k under the cap, so ffmpeg never picks CBR at the cap', () => {
    expect(rate('hevc_vaapi', 24, 4000)).toEqual([
      '-global_quality:0',
      '24',
      '-b:0',
      '3999k',
      '-maxrate:0',
      '4000k',
    ]);
  });

  it('AV1 has no -qp: global_quality as a quantizer index, 4 × the node quality (63 is 255)', () => {
    expect(rate('av1_vaapi', 24, null)).toEqual(['-rc_mode:0', 'CQP', '-global_quality:0', '96']);
    expect(rate('av1_vaapi', 63, null)).toEqual(['-rc_mode:0', 'CQP', '-global_quality:0', '255']);
    // 0 would mean "unset" (the encoder's default), so the best quality asks for 1.
    expect(rate('av1_vaapi', 0, null)).toEqual(['-rc_mode:0', 'CQP', '-global_quality:0', '1']);
    expect(rate('hevc_vaapi', 0, null)).toEqual(['-rc_mode:0', 'CQP', '-qp:0', '1']);
    expect(rate('av1_vaapi', 30, 4000)).toEqual([
      '-global_quality:0',
      '120',
      '-b:0',
      '3999k',
      '-maxrate:0',
      '4000k',
    ]);
  });

  it("profiles by the encoder's own names; baseline is VA-API's constrained baseline", () => {
    expect(rate('hevc_vaapi', 24, null, 'main10')).toContain('main10');
    expect(after(rate('h264_vaapi', 24, null, 'baseline'), '-profile:0')).toBe(
      'constrained_baseline',
    );
    expect(after(rate('h264_vaapi', 24, null, 'high'), '-profile:0')).toBe('high');
    expect(() => rate('av1_vaapi', 24, null, 'main')).toThrow(
      new RenderError('profile main is not supported by av1_vaapi'),
    );
  });
});

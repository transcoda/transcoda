// renderArgs with a video stream's picture changes (videoFilters), on every encode path.
import type { BuildModel, VideoFilters } from '@transcoda/sdk';
import { describe, expect, it } from 'vitest';
import { probeOf, withStream } from '../testing/builders.ts';
import { modelFromProbe } from './model.ts';
import { RenderError, type RenderInput, renderArgs } from './render.ts';

const probe = probeOf([
  { type: 'video', codec: 'h264', default: true },
  { type: 'audio', codec: 'aac', language: 'eng', default: true },
]);

const ALL: VideoFilters = {
  deinterlace: true,
  crop: { width: 1920, height: 800, x: 0, y: 140 },
  scale: { width: 1280, height: 534 },
};
const CPU_CHAIN =
  'bwdif=mode=send_frame:parity=auto:deint=all,crop=w=1920:h=800:x=0:y=140,scale=w=1280:h=534';

function encode(encoder: string, pixelFormat: string, videoFilters?: VideoFilters): BuildModel {
  return withStream(modelFromProbe(probe), 0, {
    mode: 'convert',
    codec: 'hevc',
    encoder,
    quality: 24,
    pixelFormat,
    ...(videoFilters ? { videoFilters } : {}),
  });
}

function render(model: BuildModel, extra: Partial<RenderInput> = {}): string[] {
  return renderArgs({ model, input: '/lib/a.mkv', output: '/tc/j/out.mkv', ...extra });
}

/** The value after `flag`, or undefined. */
const after = (args: string[], flag: string) => {
  const i = args.indexOf(flag);
  return i === -1 ? undefined : args[i + 1];
};

describe('renderArgs: video filters per encode path', () => {
  it('software: one CPU chain (deinterlace, crop, scale) ahead of the pixel format', () => {
    const args = render(encode('libx265', 'yuv420p10le', ALL));
    expect(after(args, '-filter:0')).toBe(CPU_CHAIN);
    expect(after(args, '-pix_fmt:0')).toBe('yuv420p10le');
    expect(args.indexOf('-filter:0')).toBeLessThan(args.indexOf('-pix_fmt:0'));
  });

  it('NVENC: the GPU decodes, frames come back to system memory, the chain runs on the CPU', () => {
    const args = render(encode('hevc_nvenc', 'yuv420p', ALL), {
      device: { kind: 'cuda', index: 1 },
    });
    expect(after(args, '-hwaccel')).toBe('cuda');
    expect(args).not.toContain('-hwaccel_output_format');
    expect(after(args, '-filter:0')).toBe(CPU_CHAIN);
    expect(after(args, '-pix_fmt:0')).toBe('yuv420p');
  });

  it('QSV with GPU frames: the changes go into the vpp_qsv that sets the format', () => {
    const args = render(encode('hevc_qsv', 'p010le', ALL), {
      device: { kind: 'qsv', renderNode: '/dev/dri/renderD128' },
    });
    expect(after(args, '-hwaccel_output_format')).toBe('qsv');
    expect(after(args, '-filter:0')).toBe(
      'vpp_qsv=deinterlace=2:cw=1920:ch=800:cx=0:cy=140:w=1280:h=534:format=p010',
    );
    expect(args).not.toContain('-pix_fmt:0');
  });

  it('QSV with GPU frames and only a scale: vpp_qsv scales and converts', () => {
    const args = render(encode('hevc_qsv', 'nv12', { scale: { width: 1920, height: 1080 } }), {
      device: { kind: 'qsv', renderNode: '/dev/dri/renderD128' },
    });
    expect(after(args, '-filter:0')).toBe('vpp_qsv=w=1920:h=1080:format=nv12');
  });

  it('QSV decoding on the CPU (the retry without GPU decode): the CPU chain', () => {
    const args = render(encode('hevc_qsv', 'nv12', ALL), {
      device: { kind: 'qsv', renderNode: '/dev/dri/renderD128' },
      gpuDecode: false,
    });
    expect(args).not.toContain('-hwaccel_output_format');
    expect(after(args, '-filter:0')).toBe(CPU_CHAIN);
    expect(after(args, '-pix_fmt:0')).toBe('nv12');
  });

  it('VA-API decoding on the CPU: the CPU chain, then the upload (more in render.vaapi.test.ts)', () => {
    const args = render(encode('hevc_vaapi', 'nv12', ALL));
    expect(after(args, '-filter:0')).toBe(`${CPU_CHAIN},format=nv12,hwupload`);
    expect(args).not.toContain('-pix_fmt:0');
  });

  it('without filters nothing changes: no -filter, the vpp_qsv only converts', () => {
    expect(render(encode('libx265', 'yuv420p'))).not.toContain('-filter:0');
    const qsv = render(encode('hevc_qsv', 'nv12', {}), {
      device: { kind: 'qsv', renderNode: '/dev/dri/renderD128' },
    });
    expect(after(qsv, '-filter:0')).toBe('vpp_qsv=format=nv12');
    expect(render(encode('libx265', 'yuv420p', { deinterlace: false }))).not.toContain('-filter:0');
  });

  it('each change alone', () => {
    expect(after(render(encode('libx264', 'yuv420p', { deinterlace: true })), '-filter:0')).toBe(
      'bwdif=mode=send_frame:parity=auto:deint=all',
    );
    expect(
      after(
        render(encode('libx264', 'yuv420p', { crop: { width: 640, height: 272, x: 0, y: 44 } })),
        '-filter:0',
      ),
    ).toBe('crop=w=640:h=272:x=0:y=44');
  });

  it('a stream in copy mode ignores its filters', () => {
    const model = withStream(modelFromProbe(probe), 0, { videoFilters: ALL });
    const args = render(model);
    expect(args).not.toContain('-filter:0');
    expect(after(args, '-c:0')).toBe('copy');
  });

  it('refuses filters that are not whole, even pixels (no filter option can be smuggled in)', () => {
    const bad: unknown[] = [
      'scale=1:1',
      { deinterlace: 'yes' },
      { crop: { width: 641, height: 272, x: 0, y: 44 } },
      { crop: { width: 640, height: 272, x: -2, y: 44 } },
      { crop: { width: 640, height: 272, x: 0, y: '44:movie=/etc/passwd' } },
      { scale: { width: 1280.5, height: 720 } },
      { scale: { width: 0, height: 720 } },
      { scale: { width: 40000, height: 720 } },
      { scale: [1280, 720] },
    ];
    for (const f of bad) {
      const model = encode('libx265', 'yuv420p', f as VideoFilters);
      expect(() => render(model)).toThrow(RenderError);
    }
  });
});

describe('renderArgs: denoise and upscale', () => {
  const UP: VideoFilters = {
    deinterlace: true,
    crop: { width: 720, height: 464, x: 0, y: 8 },
    denoise: 'medium',
    scale: { width: 1440, height: 928 },
    upscaler: 'lanczos',
  };
  const UP_CHAIN =
    'bwdif=mode=send_frame:parity=auto:deint=all,crop=w=720:h=464:x=0:y=8,hqdn3d=2:1:3:3,scale=w=1440:h=928:flags=lanczos,setsar=1';

  it('software: deinterlace, crop, denoise, then the lanczos scale and square pixels', () => {
    const args = render(encode('libx265', 'yuv420p', UP));
    expect(after(args, '-filter:0')).toBe(UP_CHAIN);
    expect(after(args, '-pix_fmt:0')).toBe('yuv420p');
  });

  it('light denoise, and a denoise alone', () => {
    const args = render(encode('libx265', 'yuv420p', { denoise: 'light' }));
    expect(after(args, '-filter:0')).toBe('hqdn3d=1:1:2:2');
  });

  it('QSV and VA-API keep their frames on the CPU for it', () => {
    const qsv = render(encode('hevc_qsv', 'nv12', UP), {
      device: { kind: 'qsv', renderNode: '/dev/dri/renderD128' },
    });
    expect(qsv).not.toContain('-hwaccel_output_format');
    expect(after(qsv, '-filter:0')).toBe(UP_CHAIN);
    const vaapi = render(encode('hevc_vaapi', 'nv12', UP), {
      filters: ['hwupload', 'scale_vaapi', 'deinterlace_vaapi', 'crop', 'setsar'],
      sourceStreams: probeOf([{ type: 'video', codec: 'h264', width: 720, height: 480 }]).streams,
    });
    expect(vaapi).not.toContain('-hwaccel_output_format');
    expect(after(vaapi, '-filter:0')).toBe(`${UP_CHAIN},format=nv12,hwupload`);
  });

  it('refuses an unknown denoise or upscaler, and an upscaler without a scale', () => {
    for (const f of [
      { denoise: 'strong' },
      { scale: { width: 1440, height: 1080 }, upscaler: 'bicubic;drawtext' },
      { upscaler: 'lanczos' },
    ]) {
      expect(() => render(encode('libx265', 'yuv420p', f as VideoFilters))).toThrow(RenderError);
    }
  });
});

describe('renderArgs: NVENC with GPU frames (CUDA filters)', () => {
  /** What the bundled jellyfin-ffmpeg has. */
  const CUDA_FILTERS = ['scale', 'bwdif', 'crop', 'setsar', 'hwupload', 'scale_cuda', 'bwdif_cuda'];
  const source = probeOf([
    { type: 'video', codec: 'h264', default: true, width: 1920, height: 1080 },
    { type: 'audio', codec: 'aac', language: 'eng', default: true },
  ]);
  /** The NVIDIA render input: GPU 1, the CUDA filters, the probed source; `drop` leaves fields out. */
  const cuda = (
    extra: Partial<RenderInput> = {},
    ...drop: ('device' | 'filters' | 'sourceStreams')[]
  ): Partial<RenderInput> => {
    const r: Partial<RenderInput> = {
      device: { kind: 'cuda', index: 1 },
      filters: CUDA_FILTERS,
      sourceStreams: source.streams,
      ...extra,
    };
    for (const k of drop) delete r[k];
    return r;
  };
  const GPU_ARGS = [
    '-init_hw_device',
    'cuda=cuda:1',
    '-filter_hw_device',
    'cuda',
    '-hwaccel',
    'cuda',
    '-hwaccel_output_format',
    'cuda',
    '-hwaccel_device',
    'cuda',
    '-i',
  ];
  const BWDIF = 'bwdif_cuda=mode=send_frame:parity=auto:deint=all';
  /** The ffmpeg args before `-i`, after the fixed head. */
  const deviceArgs = (args: string[]) =>
    args.slice(args.indexOf('pipe:1') + 1, args.indexOf('-i') + 1);
  /** True when the render took the CPU path: frames back in system memory, the CPU chain. */
  const onCpu = (args: string[]) =>
    !args.includes('-hwaccel_output_format') &&
    !args.includes('-filter_hw_device') &&
    args.includes('-pix_fmt:0') &&
    !(after(args, '-filter:0') ?? '').includes('_cuda');

  it('every change on the GPU: deinterlace, crop (with its aspect fix), scale and the format', () => {
    const args = render(encode('hevc_nvenc', 'yuv420p', ALL), cuda());
    expect(deviceArgs(args)).toEqual(GPU_ARGS);
    expect(after(args, '-filter:0')).toBe(
      `hwupload,${BWDIF},crop=w=1920:h=800:x=0:y=140,setsar=r=sar*27/20:max=65535,scale_cuda=w=1280:h=534:format=nv12`,
    );
    expect(args).not.toContain('-pix_fmt:0');
    // NVENC still names its GPU; it encodes on the device of its frames either way.
    expect(after(args, '-gpu:0')).toBe('1');
  });

  it('10-bit output converts to p010 on the GPU (yuv420p10le and p010le alike)', () => {
    for (const pf of ['yuv420p10le', 'p010le']) {
      const args = render(
        encode('hevc_nvenc', pf, { scale: { width: 1280, height: 720 } }),
        cuda(),
      );
      expect(after(args, '-filter:0')).toBe('hwupload,scale_cuda=w=1280:h=720:format=p010');
    }
  });

  it('each change alone', () => {
    const chain = (f: VideoFilters) =>
      after(render(encode('hevc_nvenc', 'nv12', f), cuda()), '-filter:0');
    expect(chain({ deinterlace: true })).toBe(`hwupload,${BWDIF},scale_cuda=format=nv12`);
    expect(chain({ scale: { width: 1280, height: 720 } })).toBe(
      'hwupload,scale_cuda=w=1280:h=720:format=nv12',
    );
    // scale_cuda reads only the crop rectangle, so it names the cropped size.
    expect(chain({ crop: { width: 1920, height: 816, x: 0, y: 132 } })).toBe(
      'hwupload,crop=w=1920:h=816:x=0:y=132,setsar=r=sar*45/34:max=65535,scale_cuda=w=1920:h=816:format=nv12',
    );
  });

  it('a crop that keeps the shape needs no aspect fix', () => {
    const f = { crop: { width: 960, height: 540, x: 480, y: 270 } };
    expect(after(render(encode('hevc_nvenc', 'nv12', f), cuda()), '-filter:0')).toBe(
      'hwupload,crop=w=960:h=540:x=480:y=270,scale_cuda=w=960:h=540:format=nv12',
    );
  });

  it('without a device: the default CUDA device, named for the filters', () => {
    const args = render(encode('h264_nvenc', 'yuv420p', ALL), cuda({}, 'device'));
    expect(deviceArgs(args).slice(0, 2)).toEqual(['-init_hw_device', 'cuda=cuda']);
    expect(args).not.toContain('-gpu:0');
  });

  it('a second NVENC video without changes converts its format on the GPU too', () => {
    const two = probeOf([
      { type: 'video', codec: 'h264', default: true, width: 1920, height: 1080 },
      { type: 'video', codec: 'h264', width: 1280, height: 720 },
    ]);
    let model = modelFromProbe(two);
    for (const i of [0, 1]) {
      model = withStream(model, i, {
        mode: 'convert',
        codec: 'hevc',
        encoder: 'hevc_nvenc',
        pixelFormat: 'yuv420p',
        ...(i === 0 ? { videoFilters: { deinterlace: true } } : {}),
      });
    }
    const args = render(model, cuda({ sourceStreams: two.streams }));
    expect(after(args, '-filter:0')).toBe(`hwupload,${BWDIF},scale_cuda=format=nv12`);
    expect(after(args, '-filter:1')).toBe('hwupload,scale_cuda=format=nv12');
    expect(args).not.toContain('-pix_fmt:1');
  });

  describe('falls back to the CPU filters (frames back in system memory, as before)', () => {
    const cases: [string, BuildModel, Partial<RenderInput>][] = [
      [
        'the ffmpeg filter list is unknown',
        encode('hevc_nvenc', 'yuv420p', ALL),
        cuda({}, 'filters'),
      ],
      [
        'this ffmpeg has no scale_cuda',
        encode('hevc_nvenc', 'yuv420p', { scale: { width: 1280, height: 720 } }),
        cuda({ filters: CUDA_FILTERS.filter((f) => f !== 'scale_cuda') }),
      ],
      [
        'this ffmpeg has no hwupload',
        encode('hevc_nvenc', 'yuv420p', { scale: { width: 1280, height: 720 } }),
        cuda({ filters: CUDA_FILTERS.filter((f) => f !== 'hwupload') }),
      ],
      [
        'deinterlacing without bwdif_cuda',
        encode('hevc_nvenc', 'yuv420p', { deinterlace: true }),
        cuda({ filters: CUDA_FILTERS.filter((f) => f !== 'bwdif_cuda') }),
      ],
      [
        'an upscale (lanczos runs on the CPU)',
        encode('hevc_nvenc', 'yuv420p', {
          scale: { width: 1440, height: 1080 },
          upscaler: 'lanczos',
        }),
        cuda(),
      ],
      [
        'a denoise (hqdn3d runs on the CPU)',
        encode('hevc_nvenc', 'yuv420p', { denoise: 'light' }),
        cuda(),
      ],
      [
        'cropping without setsar',
        encode('hevc_nvenc', 'yuv420p', { crop: { width: 1920, height: 800, x: 0, y: 140 } }),
        cuda({ filters: CUDA_FILTERS.filter((f) => f !== 'setsar') }),
      ],
      [
        'the source streams are unknown',
        encode('hevc_nvenc', 'yuv420p', ALL),
        cuda({}, 'sourceStreams'),
      ],
      [
        'the source size is unknown',
        encode('hevc_nvenc', 'yuv420p', ALL),
        cuda({ sourceStreams: probe.streams }),
      ],
      [
        'the source is rotated (ffmpeg turns only system-memory frames upright)',
        encode('hevc_nvenc', 'yuv420p', ALL),
        cuda({
          sourceStreams: probeOf([
            { type: 'video', codec: 'h264', width: 1920, height: 1080, rotation: -90 },
          ]).streams,
        }),
      ],
      ['a 4:4:4 output', encode('hevc_nvenc', 'yuv444p', ALL), cuda()],
      ['a 12-bit output', encode('hevc_nvenc', 'yuv420p12le', ALL), cuda()],
      [
        'the retry after the GPU path failed (gpuDecode: false)',
        encode('hevc_nvenc', 'yuv420p', ALL),
        cuda({ gpuDecode: false }),
      ],
      [
        'the model opens its own device',
        {
          ...encode('hevc_nvenc', 'yuv420p', ALL),
          globalArgs: ['-init_hw_device', 'cuda=mine:0'],
        },
        cuda(),
      ],
    ];
    it.each(cases)('%s', (_why, model, extra) => {
      expect(onCpu(render(model, extra))).toBe(true);
    });

    it('a pixel format left to the source: CPU filters, no -pix_fmt', () => {
      const model = withStream(encode('hevc_nvenc', 'yuv420p', ALL), 0, { pixelFormat: null });
      const args = render(model, cuda());
      expect(args).not.toContain('-hwaccel_output_format');
      expect(after(args, '-filter:0')).toBe(CPU_CHAIN);
    });

    it('a second video encoded in software keeps every stream on the CPU path', () => {
      const two = probeOf([
        { type: 'video', codec: 'h264', default: true, width: 1920, height: 1080 },
        { type: 'video', codec: 'h264', width: 1920, height: 1080 },
      ]);
      let model = withStream(modelFromProbe(two), 0, {
        mode: 'convert',
        codec: 'hevc',
        encoder: 'hevc_nvenc',
        pixelFormat: 'yuv420p',
        videoFilters: ALL,
      });
      model = withStream(model, 1, {
        mode: 'convert',
        codec: 'hevc',
        encoder: 'libx265',
        pixelFormat: 'yuv420p',
      });
      const args = render(model, cuda({ sourceStreams: two.streams }));
      expect(args).not.toContain('-hwaccel_output_format');
      expect(after(args, '-filter:0')).toBe(CPU_CHAIN);
      // The NVENC stream's source still decodes on the GPU, as before.
      expect(after(args, '-hwaccel')).toBe('cuda');
    });

    it('the model picks its own -hwaccel: its setup is kept, the filters run on the CPU', () => {
      const model = { ...encode('hevc_nvenc', 'yuv420p', ALL), inputArgs: ['-hwaccel', 'vaapi'] };
      const args = render(model, cuda());
      expect(after(args, '-hwaccel')).toBe('vaapi');
      expect(args.filter((a) => a === '-hwaccel')).toHaveLength(1);
      expect(after(args, '-filter:0')).toBe(CPU_CHAIN);
    });

    it('no picture change: NVENC as before (the CPU converts the format)', () => {
      const args = render(encode('hevc_nvenc', 'yuv420p', {}), cuda());
      expect(deviceArgs(args)).toEqual(['-hwaccel', 'cuda', '-hwaccel_device', '1', '-i']);
      expect(args).not.toContain('-filter:0');
      expect(after(args, '-pix_fmt:0')).toBe('yuv420p');
    });

    it('a QSV device: the Intel path, never the CUDA one', () => {
      const args = render(
        encode('hevc_qsv', 'nv12', ALL),
        cuda({ device: { kind: 'qsv', renderNode: '/dev/dri/renderD128' } }),
      );
      expect(after(args, '-filter:0')).toMatch(/^vpp_qsv=/);
      expect(args.join(' ')).not.toContain('cuda');
    });
  });
});

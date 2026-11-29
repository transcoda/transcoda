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

  it('VA-API (no device of its own): the CPU chain', () => {
    const args = render(encode('hevc_vaapi', 'nv12', ALL));
    expect(after(args, '-filter:0')).toBe(CPU_CHAIN);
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

// renderArgs with a shader upscale (FSRCNNX, Anime4K): the Vulkan device on the encode's GPU, and
// the libplacebo step in the CPU chain, on every encode path.
import type { BuildModel, VideoFilters } from '@transcoda/sdk';
import { describe, expect, it } from 'vitest';
import { probeOf, withStream } from '../testing/builders.ts';
import { modelFromProbe } from './model.ts';
import { RenderError, type RenderInput, renderArgs, streamCodecArgs } from './render.ts';
import type { ShaderSetup } from './shaders.ts';

const probe = probeOf([
  { type: 'video', codec: 'mpeg2video', default: true, width: 720, height: 480 },
  { type: 'audio', codec: 'ac3', language: 'eng', default: true },
]);

const UP: VideoFilters = {
  denoise: 'medium',
  scale: { width: 1440, height: 1080 },
  upscaler: 'fsrcnnx',
};
const SHADER = '/usr/share/transcoda/shaders/FSRCNNX_x2_8-0-4-1.glsl';
const PLACEBO = `libplacebo=w=1440:h=1080:format=nv12:upscaler=ewa_lanczos:custom_shader_path=${SHADER}`;
const CHAIN = `hqdn3d=2:1:3:3,format=nv12,hwupload,${PLACEBO},hwdownload,format=nv12,setsar=1`;

const NODE = '/dev/dri/renderD128';
const SETUP: ShaderSetup = {
  dir: '/usr/share/transcoda/shaders',
  devices: [
    { gpu: { cuda: 0 }, available: true },
    { gpu: { cuda: 1 }, available: false, error: 'VK_ERROR_INCOMPATIBLE_DRIVER' },
    { gpu: { renderNode: NODE }, available: true },
  ],
};

function encode(encoder: string, pixelFormat: string, videoFilters: VideoFilters = UP): BuildModel {
  return withStream(modelFromProbe(probe), 0, {
    mode: 'convert',
    codec: 'hevc',
    encoder,
    quality: 24,
    pixelFormat,
    videoFilters,
  });
}

function render(model: BuildModel, extra: Partial<RenderInput> = {}): string[] {
  return renderArgs({
    model,
    input: '/lib/a.mkv',
    output: '/tc/j/out.mkv',
    shaders: SETUP,
    sourceStreams: probe.streams,
    filters: ['hwupload', 'scale_cuda', 'scale_vaapi', 'libplacebo'],
    ...extra,
  });
}

const after = (args: string[], flag: string) => {
  const i = args.indexOf(flag);
  return i === -1 ? undefined : args[i + 1];
};

/** Every value of `flag`, in order. */
const all = (args: string[], flag: string) =>
  args.flatMap((a, i) => (a === flag ? [args[i + 1]] : []));

describe('renderArgs: shader upscale', () => {
  it('software, no GPU named: the first GPU where libplacebo runs, the chain on the CPU path', () => {
    const args = render(encode('libx265', 'yuv420p'));
    expect(all(args, '-init_hw_device')).toEqual(['cuda=cu:0', 'vulkan=vk@cu']);
    expect(all(args, '-filter_hw_device')).toEqual(['vk']);
    expect(after(args, '-filter:0')).toBe(CHAIN);
    expect(after(args, '-pix_fmt:0')).toBe('yuv420p');
    // The device comes before the input it decodes.
    expect(args.indexOf('-filter_hw_device')).toBeLessThan(args.indexOf('-i'));
  });

  it("NVENC: Vulkan on the slot's GPU; the decode returns frames to system memory", () => {
    const args = render(encode('hevc_nvenc', 'yuv420p'), { device: { kind: 'cuda', index: 0 } });
    expect(all(args, '-init_hw_device')).toEqual(['cuda=cu:0', 'vulkan=vk@cu']);
    expect(after(args, '-hwaccel')).toBe('cuda');
    expect(args).not.toContain('-hwaccel_output_format');
    expect(after(args, '-filter:0')).toBe(CHAIN);
  });

  it('a 10-bit encode goes up and back as p010; Anime4K names its own file', () => {
    const args = render(encode('libx265', 'yuv420p10le', { ...UP, upscaler: 'anime4k' }));
    expect(after(args, '-filter:0')).toBe(
      'hqdn3d=2:1:3:3,format=p010,hwupload,libplacebo=w=1440:h=1080:format=p010:upscaler=ewa_lanczos:custom_shader_path=/usr/share/transcoda/shaders/Anime4K_x2_M.glsl,hwdownload,format=p010,setsar=1',
    );
  });

  it("QSV: Vulkan from the GPU's render node replaces QSV's filter device", () => {
    const args = render(encode('hevc_qsv', 'nv12'), {
      device: { kind: 'qsv', renderNode: NODE },
    });
    expect(all(args, '-init_hw_device')).toEqual([
      `qsv=qsv:hw,child_device=${NODE}`,
      `drm=dr:${NODE}`,
      'vulkan=vk@dr',
    ]);
    expect(all(args, '-filter_hw_device')).toEqual(['vk']);
    expect(args).not.toContain('-hwaccel_output_format');
    expect(after(args, '-filter:0')).toBe(CHAIN);
  });

  it('VA-API: Vulkan derived from the VA-API device, which the last upload takes back', () => {
    const args = render(encode('hevc_vaapi', 'nv12'), {
      device: { kind: 'vaapi', renderNode: NODE },
    });
    expect(all(args, '-init_hw_device')).toEqual([`vaapi=va:${NODE}`, 'vulkan=vk@va']);
    expect(all(args, '-filter_hw_device')).toEqual(['vk']);
    expect(after(args, '-filter:0')).toBe(`${CHAIN},format=nv12,hwupload=derive_device=vaapi`);
  });

  it("software: the slot's GPU where libplacebo runs there, else the first where it does", () => {
    const on = (device: NonNullable<RenderInput['device']>) =>
      all(render(encode('libx265', 'yuv420p'), { device }), '-init_hw_device');
    expect(on({ kind: 'vaapi', renderNode: NODE })).toEqual([`drm=dr:${NODE}`, 'vulkan=vk@dr']);
    expect(on({ kind: 'cuda', index: 1 })).toEqual(['cuda=cu:0', 'vulkan=vk@cu']);
  });

  it('the savings estimate reads the chain without the shaders folder', () => {
    const [video] = encode('libx265', 'yuv420p').streams;
    if (video === undefined) throw new Error('no video stream');
    expect(after(streamCodecArgs(video, 0), '-filter:0')).toBe(
      CHAIN.replace(SHADER, '/FSRCNNX_x2_8-0-4-1.glsl'),
    );
  });

  it('VA-API: a second stream without the shader also uploads to the VA-API device', () => {
    const two = probeOf([
      { type: 'video', codec: 'mpeg2video', default: true, width: 720, height: 480 },
      { type: 'video', codec: 'mpeg2video', width: 720, height: 480 },
    ]);
    const plain = {
      mode: 'convert',
      codec: 'hevc',
      encoder: 'hevc_vaapi',
      pixelFormat: 'nv12',
    } as const;
    let model = withStream(modelFromProbe(two), 0, { ...plain, videoFilters: UP });
    model = withStream(model, 1, plain);
    const args = render(model, { device: { kind: 'vaapi', renderNode: NODE } });
    expect(after(args, '-filter:1')).toBe('format=nv12,hwupload=derive_device=vaapi');
  });

  it("refuses where libplacebo does not run on the slot's GPU, with the probe's reason", () => {
    expect(() =>
      render(encode('hevc_nvenc', 'yuv420p'), { device: { kind: 'cuda', index: 1 } }),
    ).toThrow(
      new RenderError('FSRCNNX upscaling needs a Vulkan GPU: VK_ERROR_INCOMPATIBLE_DRIVER'),
    );
    expect(() =>
      render(encode('libx265', 'yuv420p'), { shaders: { dir: '/s', devices: [] } }),
    ).toThrow(/FSRCNNX upscaling needs a Vulkan GPU: no Vulkan device was probed/);
  });

  it('refuses without the shader setup, and a shaders folder a filter cannot name', () => {
    const bare = { model: encode('libx265', 'yuv420p'), input: '/l/a.mkv', output: '/t/o.mkv' };
    expect(() => renderArgs(bare)).toThrow(/FSRCNNX upscaling needs the shaders and a Vulkan GPU/);
    expect(() =>
      render(encode('libx265', 'yuv420p'), { shaders: { ...SETUP, dir: '/a:b,c' } }),
    ).toThrow(/cannot go in a filter/);
  });

  it('lanczos and a plain encode open no Vulkan device', () => {
    for (const f of [{ ...UP, upscaler: 'lanczos' as const }, { denoise: 'light' as const }]) {
      const args = render(encode('libx265', 'yuv420p', f));
      expect(args.join(' ')).not.toMatch(/vulkan|libplacebo/);
    }
  });
});

import { type Capabilities, type Gpu, VulkanDeviceSchema } from '@transcoda/contract';
import { describe, expect, it } from 'vitest';
import type { Exec } from './ffmpeg.ts';
import {
  parseSelectedDevice,
  probeVulkan,
  SHADER_FILES,
  shaderSetup,
  vulkanDeviceArgs,
  vulkanProbeArgs,
} from './vulkan.ts';

const NVIDIA: Gpu = { id: 'nvidia:1', vendor: 'nvidia', index: 1, name: 'NVIDIA GeForce RTX 3060' };
const INTEL: Gpu = {
  id: 'intel:0000:03:00.0',
  vendor: 'intel',
  index: 0,
  name: 'Intel Arc A310',
  renderNode: '/dev/dri/renderD129',
  pci: '0000:03:00.0',
};

/** ffmpeg's verbose Vulkan lines, as jellyfin-ffmpeg 8.1 prints them (the llvmpipe pair is real). */
const selected = (name: string, type: string, id = '0x2504') =>
  [
    '[Vulkan @ 0x5555] GPU listing:',
    `[Vulkan @ 0x5555]     0: ${name} (${type}) (${id})`,
    `[Vulkan @ 0x5555] Device 0 selected: ${name} (${type}) (${id})`,
    `[Vulkan @ 0x5555] Using device: ${name}`,
  ].join('\n');
const LLVMPIPE = selected('llvmpipe (LLVM 20.1.2, 256 bits)', 'software', '0x0');

/** An exec that answers each probe with `answer(args)`: stderr, or an Error to throw. */
function fakeExec(answer: (args: string[]) => string | Error): Exec & { calls: string[][] } {
  const calls: string[][] = [];
  const exec = async (_file: string, args: string[]) => {
    calls.push(args);
    const a = answer(args);
    if (a instanceof Error) throw a;
    return { stdout: '', stderr: a };
  };
  return Object.assign(exec, { calls });
}

const failure = (stderr: string) => Object.assign(new Error('exit 235'), { stderr });

const probe = (exec: Exec, gpus: Gpu[] = [NVIDIA], extra: { filters?: string[] } = {}) =>
  probeVulkan({
    ffmpeg: '/usr/lib/jellyfin-ffmpeg/ffmpeg',
    filters: extra.filters ?? ['scale', 'libplacebo'],
    gpus,
    shadersDir: '/usr/share/transcoda/shaders',
    exec,
    canRead: async () => true,
  });

describe('vulkanDeviceArgs', () => {
  it('derives Vulkan from the GPU the encode names', () => {
    expect(vulkanDeviceArgs(NVIDIA)).toEqual([
      ...['-init_hw_device', 'cuda=cu:1', '-init_hw_device', 'vulkan=vk@cu'],
    ]);
    expect(vulkanDeviceArgs(INTEL)).toEqual([
      ...['-init_hw_device', 'drm=dr:/dev/dri/renderD129', '-init_hw_device', 'vulkan=vk@dr'],
    ]);
    expect(vulkanDeviceArgs(null)).toEqual(['-init_hw_device', 'vulkan=vk']);
  });

  it('probes with one frame through hwupload, libplacebo and the shader', () => {
    const args = vulkanProbeArgs(NVIDIA, '/s/FSRCNNX_x2_8-0-4-1.glsl');
    expect(args).toContain('verbose');
    expect(args.join(' ')).toContain(
      '-filter_hw_device vk -f lavfi -i color=c=gray:s=64x64:r=1:d=1 -vf format=yuv420p,hwupload,libplacebo=w=128:h=128:format=yuv420p:custom_shader_path=/s/FSRCNNX_x2_8-0-4-1.glsl,hwdownload,format=yuv420p -frames:v 1',
    );
  });
});

describe('parseSelectedDevice', () => {
  it('reads the device and its type', () => {
    expect(parseSelectedDevice(selected('NVIDIA GeForce RTX 3060', 'discrete'))).toEqual({
      name: 'NVIDIA GeForce RTX 3060',
      type: 'discrete',
    });
    expect(parseSelectedDevice(LLVMPIPE)).toEqual({
      name: 'llvmpipe (LLVM 20.1.2, 256 bits)',
      type: 'software',
    });
    expect(parseSelectedDevice('no vulkan here')).toBeNull();
  });
});

describe('probeVulkan', () => {
  it('is available on a GPU whose Vulkan device runs the shader', async () => {
    const exec = fakeExec(() => selected('NVIDIA GeForce RTX 3060', 'discrete'));
    const out = await probe(exec, [NVIDIA, INTEL]);
    expect(out.map((v) => VulkanDeviceSchema.parse(v))).toEqual([
      { gpuId: 'nvidia:1', available: true, device: 'NVIDIA GeForce RTX 3060' },
      { gpuId: 'intel:0000:03:00.0', available: true, device: 'NVIDIA GeForce RTX 3060' },
    ]);
    expect(exec.calls).toHaveLength(2);
    expect(exec.calls[0]?.join(' ')).toContain(
      `custom_shader_path=/usr/share/transcoda/shaders/${SHADER_FILES.fsrcnnx}`,
    );
  });

  it('counts a software device (llvmpipe) as unavailable', async () => {
    const out = await probe(fakeExec(() => LLVMPIPE));
    expect(out).toEqual([
      {
        gpuId: 'nvidia:1',
        available: false,
        error:
          'only a software Vulkan device (llvmpipe (LLVM 20.1.2, 256 bits)), which runs on the CPU',
      },
    ]);
  });

  it('says why when ffmpeg fails', async () => {
    // jellyfin-ffmpeg 8.1 in a container without a GPU
    const stderr = [
      '[Vulkan @ 0x5555] Supported layers:',
      '[Vulkan @ 0x5555] No devices found: VK_ERROR_INITIALIZATION_FAILED!',
      'Device creation failed: -19.',
      "Failed to set value 'vulkan=vk@cu' for option 'init_hw_device': No such device",
      'Error parsing global options: No such device',
      '',
      'Exiting with exit code -19',
    ].join('\n');
    const out = await probe(fakeExec(() => failure(stderr)));
    expect(out).toEqual([
      {
        gpuId: 'nvidia:1',
        available: false,
        error: 'No devices found: VK_ERROR_INITIALIZATION_FAILED!',
      },
    ]);
  });

  it('is unavailable when ffmpeg does not name the device it used', async () => {
    const out = await probe(fakeExec(() => ''));
    expect(out[0]).toMatchObject({
      available: false,
      error: expect.stringContaining('did not say'),
    });
  });

  it('probes the default device when no GPU was listed', async () => {
    const exec = fakeExec(() => selected('Intel(R) Arc(tm) A310 Graphics (DG2)', 'discrete'));
    expect(await probe(exec, [])).toEqual([
      { gpuId: null, available: true, device: 'Intel(R) Arc(tm) A310 Graphics (DG2)' },
    ]);
    expect(exec.calls[0]).toContain('vulkan=vk');
  });

  it('runs nothing without libplacebo or a shader', async () => {
    const exec = fakeExec(() => new Error('not run'));
    expect(await probe(exec, [NVIDIA], { filters: ['scale'] })).toEqual([
      { gpuId: 'nvidia:1', available: false, error: 'this ffmpeg has no libplacebo filter' },
    ]);
    const missing = await probeVulkan({
      ffmpeg: 'ffmpeg',
      filters: ['libplacebo'],
      gpus: [NVIDIA],
      shadersDir: '/nowhere',
      exec,
      canRead: async (p) => !p.endsWith(SHADER_FILES.anime4k),
    });
    expect(missing).toEqual([
      {
        gpuId: 'nvidia:1',
        available: false,
        error: `shader ${SHADER_FILES.anime4k} not found in /nowhere`,
      },
    ]);
    expect(exec.calls).toHaveLength(0);
  });

  it('skips an Intel or AMD GPU without a render node', async () => {
    const { renderNode: _, ...noNode } = INTEL;
    const exec = fakeExec(() => selected('NVIDIA GeForce RTX 3060', 'discrete'));
    expect((await probe(exec, [NVIDIA, noNode])).map((v) => v.gpuId)).toEqual(['nvidia:1']);
  });
});

const capsOf = (more: Partial<Extract<Capabilities, { available: true }>> = {}): Capabilities => ({
  available: true,
  path: '/usr/bin/ffmpeg',
  version: '8.1',
  encoders: [],
  hwaccels: [],
  filters: ['libplacebo'],
  ...more,
});

describe('shaderSetup', () => {
  it('names each probed GPU as the render opens it, and drops GPUs no longer listed', () => {
    const caps = capsOf({
      gpus: [NVIDIA, INTEL],
      vulkan: [
        { gpuId: 'nvidia:1', available: true, device: 'NVIDIA GeForce RTX 3060' },
        { gpuId: INTEL.id, available: false, error: 'VK_ERROR_INITIALIZATION_FAILED' },
        { gpuId: 'nvidia:7', available: true, device: 'gone' },
      ],
    });
    expect(shaderSetup(caps, '/s')).toEqual({
      dir: '/s',
      devices: [
        { gpu: { cuda: 1 }, available: true },
        {
          gpu: { renderNode: '/dev/dri/renderD129' },
          available: false,
          error: 'VK_ERROR_INITIALIZATION_FAILED',
        },
      ],
    });
  });

  it('keeps the default device, and has none without ffmpeg or a probe', () => {
    const caps = capsOf({ vulkan: [{ gpuId: null, available: true, device: 'Arc' }] });
    expect(shaderSetup(caps, '/s').devices).toEqual([{ gpu: null, available: true }]);
    expect(shaderSetup(capsOf(), '/s').devices).toEqual([]);
    expect(
      shaderSetup({ available: false, path: 'ffmpeg', error: 'no ffmpeg' }, '/s').devices,
    ).toEqual([]);
  });
});

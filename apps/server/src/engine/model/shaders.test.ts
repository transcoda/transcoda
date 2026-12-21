import { describe, expect, it } from 'vitest';
import { isShaderUpscaler, type ShaderSetup, shaderGpu, vulkanInitArgs } from './shaders.ts';

const NODE = '/dev/dri/renderD129';

describe('shaderGpu', () => {
  const setup: ShaderSetup = {
    dir: '/s',
    devices: [
      { gpu: { cuda: 0 }, available: false, error: 'no graphics capability' },
      { gpu: { cuda: 1 }, available: true },
      { gpu: { renderNode: NODE }, available: true },
    ],
  };

  it("takes the encode's own GPU, by CUDA index or render node", () => {
    expect(shaderGpu(setup, { kind: 'cuda', index: 1 })).toEqual({ gpu: { cuda: 1 } });
    expect(shaderGpu(setup, { kind: 'qsv', renderNode: NODE })).toEqual({
      gpu: { renderNode: NODE },
    });
    expect(shaderGpu(setup, { kind: 'vaapi', renderNode: NODE })).toEqual({
      gpu: { renderNode: NODE },
    });
  });

  it("says why when libplacebo does not run on the encode's GPU, or it was not probed", () => {
    expect(shaderGpu(setup, { kind: 'cuda', index: 0 })).toEqual({
      error: 'no graphics capability',
    });
    expect(shaderGpu(setup, { kind: 'cuda', index: 5 })).toEqual({
      error: 'no Vulkan device was probed on this GPU',
    });
  });

  it('without a device: the default device when probed, else the first GPU where it runs', () => {
    expect(shaderGpu(setup, undefined)).toEqual({ gpu: { cuda: 1 } });
    const fallback: ShaderSetup = {
      dir: '/s',
      devices: [{ gpu: null, available: false, error: 'VK_ERROR_INITIALIZATION_FAILED' }],
    };
    expect(shaderGpu(fallback, undefined)).toEqual({ error: 'VK_ERROR_INITIALIZATION_FAILED' });
    // A GPU in a container without nvidia-smi: only the default device was probed.
    const only: ShaderSetup = { dir: '/s', devices: [{ gpu: null, available: true }] };
    expect(shaderGpu(only, { kind: 'cuda', index: 0 })).toEqual({ gpu: null });
  });
});

describe('vulkanInitArgs', () => {
  it("derives Vulkan from the encode's device", () => {
    expect(vulkanInitArgs({ cuda: 2 })).toEqual([
      ...['-init_hw_device', 'cuda=cu:2', '-init_hw_device', 'vulkan=vk@cu'],
    ]);
    expect(vulkanInitArgs({ renderNode: NODE })).toEqual([
      ...['-init_hw_device', `drm=dr:${NODE}`, '-init_hw_device', 'vulkan=vk@dr'],
    ]);
    expect(vulkanInitArgs(null)).toEqual(['-init_hw_device', 'vulkan=vk']);
    expect(vulkanInitArgs({ renderNode: NODE }, true)).toEqual(['-init_hw_device', 'vulkan=vk@va']);
  });
});

it('isShaderUpscaler: FSRCNNX and Anime4K, not lanczos', () => {
  expect(['fsrcnnx', 'anime4k', 'lanczos', undefined, 'x'].map(isShaderUpscaler)).toEqual([
    true,
    true,
    false,
    false,
    false,
  ]);
});

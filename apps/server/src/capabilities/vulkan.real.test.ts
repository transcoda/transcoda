// The shader upscaling probe against a real ffmpeg. In the e2e container: jellyfin-ffmpeg (it has
// libplacebo) and the image's shaders, on a machine with no GPU, so the probe must run and report
// Vulkan unavailable with Vulkan's reason, never throw. Verifying a real GPU needs the hardware.
import { describe, expect, it } from 'vitest';
import { toolPaths } from '../engine/testing/fixtures.ts';
import { DEFAULT_SHADERS_DIR } from '../platform/config.ts';
import { makeExec, parseFilters } from './ffmpeg.ts';
import { probeVulkan } from './vulkan.ts';

const exec = makeExec({ timeout: 60_000, maxBuffer: 16 * 1024 * 1024 });
const inContainer = process.env.TRANSCODA_E2E_CONTAINER === '1';

describe.skipIf(!inContainer)('in the e2e container (CPU only)', () => {
  it('jellyfin-ffmpeg has libplacebo, the shaders are there, and no Vulkan GPU is found', async () => {
    const ffmpeg = toolPaths().ffmpegPath;
    const filters = parseFilters((await exec(ffmpeg, ['-hide_banner', '-filters'])).stdout);
    expect(filters).toContain('libplacebo');
    const out = await probeVulkan({
      ffmpeg,
      filters,
      gpus: [],
      shadersDir: DEFAULT_SHADERS_DIR,
      exec,
    });
    expect(out).toEqual([
      {
        gpuId: null,
        available: false,
        error: expect.stringMatching(/VK_ERROR|No devices found|software Vulkan device/),
      },
    ]);
  }, 60_000);
});

it('a shaders folder that does not exist leaves shader upscaling unavailable, never a throw', async () => {
  const out = await probeVulkan({
    ffmpeg: '/nonexistent/ffmpeg',
    filters: ['libplacebo'],
    gpus: [],
    shadersDir: '/nonexistent/shaders',
    exec,
  });
  expect(out).toEqual([
    {
      gpuId: null,
      available: false,
      error: 'shader FSRCNNX_x2_8-0-4-1.glsl not found in /nonexistent/shaders',
    },
  ]);
});

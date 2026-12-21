// The startup probe of shader upscaling: whether libplacebo runs on each GPU's Vulkan device
// (#468). Encode video's shader upscale methods need it; lanczos never does. Anything wrong makes
// that GPU's shader methods unavailable; it never stops the server.
import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import type { Gpu, VulkanDevice } from '@transcoda/contract';
import { defaultExec, type Exec } from './ffmpeg.ts';

/**
 * The shader files Encode video's shader methods load, in TRANSCODA_SHADERS_DIR. The image's
 * docker/shaders/install.sh writes them; the probe runs the first.
 */
export const SHADER_FILES = {
  fsrcnnx: 'FSRCNNX_x2_8-0-4-1.glsl',
  anime4k: 'Anime4K_x2_M.glsl',
} as const;
export type ShaderMethod = keyof typeof SHADER_FILES;

/**
 * The `-init_hw_device` arguments that open `gpu`'s Vulkan device, by deriving it from the device
 * the encode already names, so Vulkan and the encoder agree on the GPU: from CUDA by the GPU's
 * UUID, from DRM by its render node. Null `gpu`: ffmpeg's default Vulkan device.
 */
export function vulkanDeviceArgs(gpu: Gpu | null): string[] {
  if (gpu === null) return ['-init_hw_device', 'vulkan=vk'];
  if (gpu.vendor === 'nvidia') {
    return ['-init_hw_device', `cuda=cu:${gpu.index}`, '-init_hw_device', 'vulkan=vk@cu'];
  }
  return [
    ...['-init_hw_device', `drm=dr:${gpu.renderNode ?? ''}`],
    ...['-init_hw_device', 'vulkan=vk@dr'],
  ];
}

/**
 * One frame, upscaled 2× by libplacebo with `shader`: proves Vulkan opens on the device, the
 * shader compiles and the frames go up and back. Verbose, for the "Device N selected" line.
 */
export function vulkanProbeArgs(gpu: Gpu | null, shader: string): string[] {
  return [
    ...['-hide_banner', '-nostdin', '-v', 'verbose'],
    ...vulkanDeviceArgs(gpu),
    ...['-filter_hw_device', 'vk'],
    ...['-f', 'lavfi', '-i', 'color=c=gray:s=64x64:r=1:d=1'],
    '-vf',
    `format=yuv420p,hwupload,libplacebo=w=128:h=128:format=yuv420p:custom_shader_path=${shader},hwdownload,format=yuv420p`,
    ...['-frames:v', '1', '-f', 'null', '-'],
  ];
}

/** The device ffmpeg's Vulkan context picked, from its verbose log. */
export interface SelectedDevice {
  name: string;
  /** Vulkan's device type, as ffmpeg prints it: integrated, discrete, virtual, software, unknown. */
  type: string;
}

/** `Device 0 selected: NVIDIA GeForce RTX 3060 (discrete) (0x2504)`, or null without one. */
export function parseSelectedDevice(stderr: string): SelectedDevice | null {
  const m = /Device \d+ selected: (.+) \(([a-z]+)\) \(0x[0-9a-f]+\)\s*$/m.exec(stderr);
  return m?.[1] && m[2] ? { name: m[1], type: m[2] } : null;
}

/** Why a run failed, from ffmpeg's stderr without the `[x @ 0x…]` prefixes. */
function reason(err: unknown): string {
  const stderr = (err as { stderr?: unknown } | null)?.stderr;
  const lines =
    typeof stderr === 'string'
      ? stderr
          .split('\n')
          .map((l) => l.replace(/^(?:\[[^\]]*\]\s*)+/, '').trim())
          .filter((l) => l.length > 0 && !/^Exiting with exit code/.test(l))
      : [];
  // Vulkan's own error first ("No devices found: VK_ERROR_INITIALIZATION_FAILED!"); the lines
  // after it only repeat that the device could not be made.
  const line =
    lines.find((l) => /VK_ERROR|no devices found/i.test(l)) ??
    lines.findLast((l) => /vulkan|placebo|shader/i.test(l)) ??
    lines.at(-1);
  return line ?? (err instanceof Error ? err.message : String(err));
}

/** One GPU's probe. Never throws. */
export async function probeVulkanDevice(
  ffmpeg: string,
  gpu: Gpu | null,
  shader: string,
  exec: Exec,
): Promise<VulkanDevice> {
  const gpuId = gpu?.id ?? null;
  let stderr: string;
  try {
    stderr = (await exec(ffmpeg, vulkanProbeArgs(gpu, shader), { timeoutMs: 30_000 })).stderr;
  } catch (e) {
    return { gpuId, available: false, error: reason(e) };
  }
  const selected = parseSelectedDevice(stderr);
  if (selected === null) {
    return { gpuId, available: false, error: 'ffmpeg did not say which Vulkan device it used' };
  }
  if (selected.type === 'software' || /llvmpipe|lavapipe|swiftshader/i.test(selected.name)) {
    return {
      gpuId,
      available: false,
      error: `only a software Vulkan device (${selected.name}), which runs on the CPU`,
    };
  }
  return { gpuId, available: true, device: selected.name };
}

/** Whether a file can be read. */
const readable = async (path: string): Promise<boolean> => {
  try {
    await access(path, constants.R_OK);
    return true;
  } catch {
    return false;
  }
};

/**
 * Probes shader upscaling on every GPU (Intel and AMD need a render node), or on ffmpeg's default
 * Vulkan device when none was listed (a GPU in a container without nvidia-smi). Needs ffmpeg's
 * `libplacebo` filter and every file in SHADER_FILES. Never throws: each entry is usable, or says
 * why not. One at a time, so the probes do not compete for a GPU at start.
 */
export async function probeVulkan(opts: {
  ffmpeg: string;
  filters: readonly string[];
  gpus: readonly Gpu[];
  shadersDir: string;
  exec?: Exec;
  canRead?: (path: string) => Promise<boolean>;
}): Promise<VulkanDevice[]> {
  const { ffmpeg, filters, shadersDir, exec = defaultExec, canRead = readable } = opts;
  const gpus = opts.gpus.filter((g) => g.vendor === 'nvidia' || g.renderNode !== undefined);
  const targets: (Gpu | null)[] = gpus.length > 0 ? gpus : [null];
  const none = (error: string): VulkanDevice[] =>
    targets.map((g) => ({ gpuId: g?.id ?? null, available: false, error }));
  if (!filters.includes('libplacebo')) return none('this ffmpeg has no libplacebo filter');
  for (const file of Object.values(SHADER_FILES)) {
    if (!(await canRead(join(shadersDir, file)))) {
      return none(`shader ${file} not found in ${shadersDir}`);
    }
  }
  const shader = join(shadersDir, SHADER_FILES.fsrcnnx);
  const out: VulkanDevice[] = [];
  for (const gpu of targets) out.push(await probeVulkanDevice(ffmpeg, gpu, shader, exec));
  return out;
}

/** The probe entry for the GPU an encode runs on (`gpuId` null: the default device). */
export function vulkanFor(
  vulkan: readonly VulkanDevice[] | undefined,
  gpuId: string | null,
): VulkanDevice | undefined {
  return (vulkan ?? []).find((v) => v.gpuId === gpuId);
}

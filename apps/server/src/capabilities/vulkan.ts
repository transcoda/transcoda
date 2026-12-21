// The startup probe of shader upscaling: whether libplacebo runs on each GPU's Vulkan device
// (#468). Encode video's shader upscale methods need it; lanczos never does. Anything wrong makes
// that GPU's shader methods unavailable; it never stops the server.
import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import type { Capabilities, Gpu, VulkanDevice } from '@transcoda/contract';
import {
  SHADER_FILES,
  type ShaderGpu,
  type ShaderSetup,
  vulkanInitArgs,
} from '../engine/model/model.ts';
import { defaultExec, type Exec } from './ffmpeg.ts';

export { SHADER_FILES };

/** A GPU as the render opens its Vulkan device: NVIDIA by CUDA index, others by render node. */
function shaderGpuOf(gpu: Gpu | null): ShaderGpu {
  if (gpu === null) return null;
  return gpu.vendor === 'nvidia' ? { cuda: gpu.index } : { renderNode: gpu.renderNode ?? '' };
}

/**
 * The `-init_hw_device` arguments that open `gpu`'s Vulkan device, as an encode on it does
 * (model/shaders.ts vulkanInitArgs): from CUDA by index, from DRM by render node. Null `gpu`:
 * ffmpeg's default Vulkan device.
 */
export function vulkanDeviceArgs(gpu: Gpu | null): string[] {
  return vulkanInitArgs(shaderGpuOf(gpu));
}

/**
 * What the render needs for a shader upscale, from the probe: the shaders folder and each probed
 * device by how the render names its GPU. A probe entry for a GPU no longer listed is left out.
 */
export function shaderSetup(caps: Capabilities, shadersDir: string): ShaderSetup {
  if (!caps.available) return { dir: shadersDir, devices: [] };
  const gpus = caps.gpus ?? [];
  const devices = (caps.vulkan ?? []).flatMap((v) => {
    const gpu = v.gpuId === null ? null : gpus.find((g) => g.id === v.gpuId);
    if (gpu === undefined) return [];
    const at = shaderGpuOf(gpu);
    return [
      v.available
        ? { gpu: at, available: true as const }
        : { gpu: at, available: false as const, error: v.error },
    ];
  });
  return { dir: shadersDir, devices };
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

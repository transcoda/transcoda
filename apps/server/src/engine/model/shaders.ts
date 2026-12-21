// Shader upscaling (#468): Encode video's FSRCNNX and Anime4K methods run a GLSL shader in
// libplacebo on a Vulkan device. The files are the server's own (TRANSCODA_SHADERS_DIR, never a
// setting); the device is the encode's GPU, where the startup probe (capabilities/vulkan.ts) found
// libplacebo working. Internal to model/: code outside imports it through model.ts.
import type { VideoUpscaler } from '@transcoda/sdk';
import type { RenderDevice } from './render.ts';

/** The upscalers that run a shader rather than ffmpeg's `scale`. */
export type ShaderUpscaler = Exclude<VideoUpscaler, 'lanczos'>;

/**
 * Each shader upscaler's file in the shaders folder. docker/shaders/install.sh writes them; the
 * startup probe runs the first.
 */
export const SHADER_FILES: Readonly<Record<ShaderUpscaler, string>> = {
  fsrcnnx: 'FSRCNNX_x2_8-0-4-1.glsl',
  anime4k: 'Anime4K_x2_M.glsl',
};

/** The upscalers' names as the plan and the errors write them. */
export const SHADER_NAMES: Readonly<Record<ShaderUpscaler, string>> = {
  fsrcnnx: 'FSRCNNX',
  anime4k: 'Anime4K',
};

export function isShaderUpscaler(u: string | undefined): u is ShaderUpscaler {
  return u !== undefined && Object.hasOwn(SHADER_FILES, u);
}

/**
 * A GPU as ffmpeg opens its Vulkan device: by CUDA index (NVIDIA) or DRM render node (Intel,
 * AMD). Null: ffmpeg's default Vulkan device.
 */
export type ShaderGpu = { cuda: number } | { renderNode: string } | null;

/** One probed device: libplacebo runs there, or why not. */
export type ShaderDevice = { gpu: ShaderGpu } & (
  | { available: true }
  | { available: false; error: string }
);

/** What the render needs for a shader upscale: the shaders folder and the probed devices. */
export interface ShaderSetup {
  dir: string;
  devices: readonly ShaderDevice[];
}

const sameGpu = (a: ShaderGpu, b: ShaderGpu): boolean =>
  a === null || b === null
    ? a === b
    : 'cuda' in a
      ? 'cuda' in b && a.cuda === b.cuda
      : 'renderNode' in b && a.renderNode === b.renderNode;

const gpuOf = (device: RenderDevice): ShaderGpu =>
  device.kind === 'cuda' ? { cuda: device.index } : { renderNode: device.renderNode };

/**
 * The Vulkan device an encode on `device` runs its shader on, or why it cannot: the device's own
 * GPU as probed, else ffmpeg's default device when that is what was probed (a GPU in a container
 * without nvidia-smi). Without a device (a software encode, or no GPU named), the default device,
 * else the first GPU where libplacebo runs.
 */
export function shaderGpu(
  setup: ShaderSetup,
  device: RenderDevice | undefined,
): { gpu: ShaderGpu } | { error: string } {
  const { devices } = setup;
  const fallback = devices.find((d) => d.gpu === null);
  const entry =
    device === undefined
      ? (fallback ?? devices.find((d) => d.available) ?? devices[0])
      : (devices.find((d) => sameGpu(d.gpu, gpuOf(device))) ?? fallback);
  if (entry === undefined) return { error: 'no Vulkan device was probed on this GPU' };
  return entry.available ? { gpu: entry.gpu } : { error: entry.error };
}

/**
 * The `-init_hw_device` arguments that open `gpu`'s Vulkan device as `vk`, derived from the
 * device the encode names so both agree on the GPU: from CUDA by index, from DRM by render node.
 * `fromVaapi`: derived from the VA-API device `va` the encode already opened, so an upload to it
 * after the shader (`hwupload=derive_device=vaapi`) finds that same device.
 */
export function vulkanInitArgs(gpu: ShaderGpu, fromVaapi = false): string[] {
  if (fromVaapi) return ['-init_hw_device', 'vulkan=vk@va'];
  if (gpu === null) return ['-init_hw_device', 'vulkan=vk'];
  if ('cuda' in gpu) {
    return ['-init_hw_device', `cuda=cu:${gpu.cuda}`, '-init_hw_device', 'vulkan=vk@cu'];
  }
  return ['-init_hw_device', `drm=dr:${gpu.renderNode}`, '-init_hw_device', 'vulkan=vk@dr'];
}

/**
 * A shader path a filter option can carry as it is: no `:`, `,`, quote or backslash that the
 * filter graph would read as syntax.
 */
export const SAFE_SHADER_PATH = /^\/[A-Za-z0-9_\-./+@]+$/;

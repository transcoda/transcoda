// A video stream's picture changes (StreamPlan.videoFilters): their checks, the ffmpeg filters
// each encode path runs them with, the size they leave and the plan's words for them. Internal to
// model/: code outside imports it through model.ts.
//
// Where the filters run, per path (docs/dev/engine.md, "Video filters"):
// - software, and NVENC or QSV without GPU frames: on the CPU (bwdif, crop, scale). NVENC then
//   decodes on the GPU but its frames come back to system memory (no -hwaccel_output_format), so
//   the CPU filters see them as they see a software decode.
// - NVENC with GPU frames (render's cudaFrames): on the NVIDIA GPU (bwdif_cuda, crop, scale_cuda),
//   with scale_cuda converting the pixel format, so the frames never leave the GPU.
// - QSV with GPU frames (render's qsvFrames): on the Intel GPU, in the vpp_qsv filter that already
//   converts the pixel format, so the frames never leave the GPU.
// - VA-API with GPU frames (render's vaapiFrames): on the GPU (deinterlace_vaapi, crop,
//   scale_vaapi), with scale_vaapi converting the pixel format. Without GPU frames, the CPU
//   chain, then format and hwupload: a VA-API encoder takes only VA-API surfaces.
// - A denoise or an upscaler (`cpuOnly`) always runs on the CPU: the GPU paths above then take
//   the CPU chain instead (render's gpuFrames). An upscale starts from a small picture, so the CPU
//   decode and filters cost little. A shader upscaler (shaders.ts) is the one step in that chain
//   on a GPU: hwupload to Vulkan, libplacebo, hwdownload.
import type { VideoDenoise, VideoFilters } from '@transcoda/sdk';
import type { ProbeStream } from '@transcoda/shared';
import { RenderError } from './encoders.ts';
import { isShaderUpscaler, SAFE_SHADER_PATH, SHADER_FILES, SHADER_NAMES } from './shaders.ts';

/** The largest picture side any filter may name (8K is 7680; DCI 8K 8192). */
const MAX_SIDE = 16384;

export interface Size {
  width: number;
  height: number;
}

/** True when the filters change the picture at all. */
export function hasFilters(f: VideoFilters | undefined): f is VideoFilters {
  return (
    f !== undefined &&
    (f.deinterlace === true ||
      f.crop !== undefined ||
      f.denoise !== undefined ||
      f.scale !== undefined)
  );
}

/**
 * Denoise's strengths as hqdn3d's luma spatial, chroma spatial, luma temporal and chroma temporal
 * strengths (hqdn3d's own default is 4:3:6:4.5). `medium` is the one tested on old film and SD TV
 * (#468): it took a film's frame-to-frame flicker down by about 60% and kept its detail. `light`
 * is about half of it, for a cleaner source.
 */
export const DENOISE_FILTERS: Readonly<Record<VideoDenoise, string>> = {
  light: 'hqdn3d=1:1:2:2',
  medium: 'hqdn3d=2:1:3:3',
};

/** The upscalers ffmpeg's `scale` runs, by its flags. */
const UPSCALER_FLAGS: Readonly<Record<'lanczos', string>> = { lanczos: 'lanczos' };

const UPSCALERS = [...Object.keys(UPSCALER_FLAGS), ...Object.keys(SHADER_FILES)];

/**
 * True when the filters must run on the CPU, whatever the encode path: a denoise or an upscaler
 * has no GPU filter here.
 */
export function cpuOnly(f: VideoFilters | undefined): boolean {
  return f?.denoise !== undefined || f?.upscaler !== undefined;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** A whole, even number of pixels in [min, MAX_SIDE]. */
function evenPixels(v: unknown, min: number): boolean {
  return (
    Number.isSafeInteger(v) &&
    (v as number) % 2 === 0 &&
    (v as number) >= min &&
    (v as number) <= MAX_SIDE
  );
}

/**
 * Why `f` cannot be rendered, or null. Every value lands in a filter string, so anything but a
 * boolean or a whole, even pixel count is refused: a plugin's model must not add filter options.
 */
export function filterProblem(f: unknown): string | null {
  if (f === undefined) return null;
  if (!isObject(f)) return 'videoFilters must be an object';
  if (f.deinterlace !== undefined && typeof f.deinterlace !== 'boolean') {
    return 'videoFilters.deinterlace must be true or false';
  }
  if (f.crop !== undefined) {
    const c = f.crop;
    if (!isObject(c) || !evenPixels(c.width, 2) || !evenPixels(c.height, 2)) {
      return 'videoFilters.crop needs an even width and height of at least 2 pixels';
    }
    if (!evenPixels(c.x, 0) || !evenPixels(c.y, 0)) {
      return 'videoFilters.crop needs an even x and y of at least 0';
    }
  }
  if (f.denoise !== undefined && !Object.hasOwn(DENOISE_FILTERS, f.denoise as string)) {
    return `videoFilters.denoise must be one of ${Object.keys(DENOISE_FILTERS).join(', ')}`;
  }
  if (f.scale !== undefined) {
    const sc = f.scale;
    if (!isObject(sc) || !evenPixels(sc.width, 2) || !evenPixels(sc.height, 2)) {
      return 'videoFilters.scale needs an even width and height of at least 2 pixels';
    }
  }
  if (f.upscaler !== undefined) {
    if (!UPSCALERS.includes(f.upscaler as string)) {
      return `videoFilters.upscaler must be one of ${UPSCALERS.join(', ')}`;
    }
    if (f.scale === undefined) return 'videoFilters.upscaler needs a scale';
  }
  return null;
}

/**
 * A shader upscale's part of the CPU chain: the shader file and the 4:2:0 format the frames go up
 * to the Vulkan device in (nv12, or p010 for a 10-bit encode).
 */
export interface ShaderChain {
  path: string;
  format: GpuFormat;
}

/**
 * The shader upscale on the `-filter_hw_device` (Vulkan): up, libplacebo at the planned size
 * with the shader (ewa_lanczos for what the shader's 2× leaves), and back to system memory.
 * libplacebo stretches the picture to `w`×`h`, as `scale` does.
 */
function shaderScale(size: Size, shader: ShaderChain): string[] {
  if (!SAFE_SHADER_PATH.test(shader.path)) {
    throw new RenderError(`shader path ${JSON.stringify(shader.path)} cannot go in a filter`);
  }
  const { format } = shader;
  return [
    `format=${format}`,
    'hwupload',
    `libplacebo=w=${size.width}:h=${size.height}:format=${format}:upscaler=ewa_lanczos:custom_shader_path=${shader.path}`,
    'hwdownload',
    `format=${format}`,
  ];
}

/**
 * The CPU filter chain: bwdif (every frame, one frame out per frame in), crop, hqdn3d, then scale.
 * Null when there is nothing to do. Deinterlacing comes first: a crop at an odd line would swap
 * the fields of an interlaced frame, and hqdn3d's temporal pass needs whole frames. The denoise
 * runs before the scale, on the fewest pixels, and so its noise is not enlarged. An upscale ends
 * with `setsar=1`: its size is the shape a player shows, so its pixels are square. A shader
 * upscaler scales with libplacebo instead (`shaderScale`), and needs `shader`.
 */
export function cpuFilterChain(f: VideoFilters | undefined, shader?: ShaderChain): string | null {
  if (!hasFilters(f)) return null;
  const chain: string[] = [];
  if (f.deinterlace === true) chain.push('bwdif=mode=send_frame:parity=auto:deint=all');
  if (f.crop) chain.push(`crop=w=${f.crop.width}:h=${f.crop.height}:x=${f.crop.x}:y=${f.crop.y}`);
  if (f.denoise) chain.push(DENOISE_FILTERS[f.denoise]);
  const up = f.upscaler;
  if (f.scale) {
    if (isShaderUpscaler(up)) {
      if (shader === undefined) {
        throw new RenderError(`${SHADER_NAMES[up]} upscaling needs its shader`);
      }
      chain.push(...shaderScale(f.scale, shader), 'setsar=1');
    } else {
      const flags = up ? `:flags=${UPSCALER_FLAGS[up]}` : '';
      chain.push(`scale=w=${f.scale.width}:h=${f.scale.height}${flags}`);
      if (up) chain.push('setsar=1');
    }
  }
  return chain.join(',');
}

/**
 * The vpp_qsv filter for QSV frames on the GPU: the format conversion it always did, plus the
 * GPU's motion-adaptive deinterlacer (2, "advanced"), the crop rectangle and the output size.
 */
export function qsvFilter(f: VideoFilters | undefined, format: 'nv12' | 'p010'): string {
  const opts: string[] = [];
  if (f?.deinterlace === true) opts.push('deinterlace=2');
  if (f?.crop) {
    const c = f.crop;
    opts.push(`cw=${c.width}`, `ch=${c.height}`, `cx=${c.x}`, `cy=${c.y}`);
  }
  if (f?.scale) opts.push(`w=${f.scale.width}`, `h=${f.scale.height}`);
  opts.push(`format=${format}`);
  return `vpp_qsv=${opts.join(':')}`;
}

/**
 * The GPU paths' output formats: NVENC and VA-API take 4:2:0 GPU frames as nv12 (8-bit) or p010
 * (10-bit).
 */
export type GpuFormat = 'nv12' | 'p010';

/** The ffmpeg filters `cudaFilter` uses for `f`: what this ffmpeg must have for the GPU path. */
export function cudaFiltersNeeded(f: VideoFilters | undefined): string[] {
  return [
    'hwupload',
    ...(f?.deinterlace === true ? ['bwdif_cuda'] : []),
    ...(f?.crop ? ['crop', 'setsar'] : []),
    'scale_cuda',
  ];
}

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

/**
 * The crop of frames on a GPU: `crop` on GPU frames only marks the rectangle (the frame's crop
 * fields) and leaves the frame size alone, and the GPU scaler after it reads just that rectangle.
 * The scaler works out the output's sample aspect ratio from the uncropped size, so `setsar` first
 * multiplies it by (crop width × source height) / (crop height × source width): the result is the
 * ratio the CPU's crop and scale give. An unknown ratio (0:1) is taken as square, which is how
 * players show it. Empty without a crop.
 */
function gpuCrop(f: VideoFilters | undefined, source: Size): string[] {
  if (!f?.crop) return [];
  const c = f.crop;
  const num = c.width * source.height;
  const den = c.height * source.width;
  const d = gcd(num, den);
  return [
    `crop=w=${c.width}:h=${c.height}:x=${c.x}:y=${c.y}`,
    ...(num !== den ? [`setsar=r=sar*${num / d}/${den / d}:max=65535`] : []),
  ];
}

/** The output size the GPU scaler names: the scale, else the crop (see gpuCrop), else none. */
function gpuSize(f: VideoFilters | undefined): string {
  const size = f?.scale ?? f?.crop;
  return size ? `w=${size.width}:h=${size.height}:` : '';
}

/**
 * The filter chain for NVENC frames on the GPU (`-hwaccel_output_format cuda`), the counterpart of
 * cpuFilterChain plus the pixel format conversion:
 * - `hwupload` (on the `-filter_hw_device`) passes CUDA frames through and uploads frames the
 *   decoder made in system memory (a codec or profile the GPU cannot decode), so one chain fits
 *   both.
 * - `bwdif_cuda`, the same deinterlacer as the CPU's, with the same options.
 * - `crop` and `setsar` (see gpuCrop), then `scale_cuda`, which always names the output size.
 * - `scale_cuda` scales and converts to `format` (nv12 or p010) for NVENC.
 * `source` is the decoded frame size (the GPU path never runs for a rotated source: ffmpeg does
 * not turn GPU frames upright).
 */
export function cudaFilter(f: VideoFilters | undefined, format: GpuFormat, source: Size): string {
  const chain = ['hwupload'];
  if (f?.deinterlace === true) chain.push('bwdif_cuda=mode=send_frame:parity=auto:deint=all');
  chain.push(...gpuCrop(f, source), `scale_cuda=${gpuSize(f)}format=${format}`);
  return chain.join(',');
}

/** The ffmpeg filters `vaapiFilter` uses for `f`: what this ffmpeg must have for the GPU path. */
export function vaapiFiltersNeeded(f: VideoFilters | undefined): string[] {
  return [
    'hwupload',
    ...(f?.deinterlace === true ? ['deinterlace_vaapi'] : []),
    ...(f?.crop ? ['crop', 'setsar'] : []),
    'scale_vaapi',
  ];
}

/**
 * The filter chain for VA-API frames on the GPU (`-hwaccel_output_format vaapi`), built like
 * cudaFilter:
 * - `hwupload` passes VA-API surfaces through and uploads frames the decoder made in system memory
 *   (a codec the GPU cannot decode).
 * - `deinterlace_vaapi=rate=frame`: one frame out per frame in, as bwdif's send_frame, with the
 *   best method the driver has.
 * - `crop` and `setsar` (see gpuCrop): the VA-API scaler reads the frame's crop fields too.
 * - `scale_vaapi` scales and converts to `format` (nv12 or p010); it always runs, since it is
 *   also the format conversion.
 */
export function vaapiFilter(f: VideoFilters | undefined, format: GpuFormat, source: Size): string {
  const chain = ['hwupload'];
  if (f?.deinterlace === true) chain.push('deinterlace_vaapi=rate=frame');
  chain.push(...gpuCrop(f, source), `scale_vaapi=${gpuSize(f)}format=${format}`);
  return chain.join(',');
}

/**
 * The chain for a VA-API encode whose frames are in system memory (decoded on the CPU): the CPU
 * filters, then the encoder's surface format (when known) and the upload to the VA-API device.
 * When a shader upscale runs in the encode (`derive`, on this stream or another) the filter device
 * is Vulkan (derived from the VA-API one), so the upload names VA-API: deriving it from Vulkan
 * gives back the device Vulkan came from.
 */
export function vaapiUploadChain(
  f: VideoFilters | undefined,
  format: GpuFormat | null,
  shader?: ShaderChain,
  derive = shader !== undefined,
): string {
  const cpu = cpuFilterChain(f, shader);
  const upload = derive ? 'hwupload=derive_device=vaapi' : 'hwupload';
  return [...(cpu === null ? [] : [cpu]), ...(format ? [`format=${format}`] : []), upload].join(
    ',',
  );
}

/** The picture's size as it is shown: width and height swapped for a quarter turn. */
export function shownSize(src: Pick<ProbeStream, 'width' | 'height' | 'rotation'>): Size | null {
  if (src.width === null || src.height === null) return null;
  const quarter = Math.abs(Math.round(src.rotation ?? 0)) % 180 === 90;
  return quarter
    ? { width: src.height, height: src.width }
    : { width: src.width, height: src.height };
}

/** The size the filters leave, from the size the picture is shown at; null when unknown. */
export function filteredSize(f: VideoFilters | undefined, shown: Size | null): Size | null {
  if (f?.scale) return { width: f.scale.width, height: f.scale.height };
  if (f?.crop) return { width: f.crop.width, height: f.crop.height };
  return shown;
}

/**
 * The plan's words for the filters: `deinterlace`, `crop to 1920x800 at 0,140`, `denoise light`,
 * `scale to 1280x534` or `upscale to 1440x1080 (lanczos)`.
 */
export function filterNotes(f: VideoFilters | undefined): string[] {
  if (!hasFilters(f)) return [];
  const notes: string[] = [];
  if (f.deinterlace === true) notes.push('deinterlace');
  if (f.crop) notes.push(`crop to ${f.crop.width}x${f.crop.height} at ${f.crop.x},${f.crop.y}`);
  if (f.denoise) notes.push(`denoise ${f.denoise}`);
  if (f.scale) {
    const size = `${f.scale.width}x${f.scale.height}`;
    notes.push(f.upscaler ? `upscale to ${size} (${f.upscaler})` : `scale to ${size}`);
  }
  return notes;
}

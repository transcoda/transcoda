// A video stream's picture changes (StreamPlan.videoFilters): their checks, the ffmpeg filters
// each encode path runs them with, the size they leave and the plan's words for them. Internal to
// model/: code outside imports it through model.ts.
//
// Where the filters run, per path (docs/dev/engine.md, "Video filters"):
// - software, VA-API, and NVENC or QSV without GPU frames: on the CPU (bwdif, crop, scale). NVENC
//   then decodes on the GPU but its frames come back to system memory (no -hwaccel_output_format),
//   so the CPU filters see them as they see a software decode.
// - NVENC with GPU frames (render's cudaFrames): on the NVIDIA GPU (bwdif_cuda, crop, scale_cuda),
//   with scale_cuda converting the pixel format, so the frames never leave the GPU.
// - QSV with GPU frames (render's qsvFrames): on the Intel GPU, in the vpp_qsv filter that already
//   converts the pixel format, so the frames never leave the GPU.
import type { VideoFilters } from '@transcoda/sdk';
import type { ProbeStream } from '@transcoda/shared';

/** The largest picture side any filter may name (8K is 7680; DCI 8K 8192). */
const MAX_SIDE = 16384;

export interface Size {
  width: number;
  height: number;
}

/** True when the filters change the picture at all. */
export function hasFilters(f: VideoFilters | undefined): f is VideoFilters {
  return (
    f !== undefined && (f.deinterlace === true || f.crop !== undefined || f.scale !== undefined)
  );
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
  if (f.scale !== undefined) {
    const sc = f.scale;
    if (!isObject(sc) || !evenPixels(sc.width, 2) || !evenPixels(sc.height, 2)) {
      return 'videoFilters.scale needs an even width and height of at least 2 pixels';
    }
  }
  return null;
}

/**
 * The CPU filter chain: bwdif (every frame, one frame out per frame in), crop, then scale. Null
 * when there is nothing to do. Deinterlacing comes first: a crop at an odd line would swap the
 * fields of an interlaced frame.
 */
export function cpuFilterChain(f: VideoFilters | undefined): string | null {
  if (!hasFilters(f)) return null;
  const chain: string[] = [];
  if (f.deinterlace === true) chain.push('bwdif=mode=send_frame:parity=auto:deint=all');
  if (f.crop) chain.push(`crop=w=${f.crop.width}:h=${f.crop.height}:x=${f.crop.x}:y=${f.crop.y}`);
  if (f.scale) chain.push(`scale=w=${f.scale.width}:h=${f.scale.height}`);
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

/** The CUDA path's output formats: NVENC takes 4:2:0 GPU frames as nv12 (8-bit) or p010 (10-bit). */
export type CudaFormat = 'nv12' | 'p010';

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
 * The filter chain for NVENC frames on the GPU (`-hwaccel_output_format cuda`), the counterpart of
 * cpuFilterChain plus the pixel format conversion:
 * - `hwupload` (on the `-filter_hw_device`) passes CUDA frames through and uploads frames the
 *   decoder made in system memory (a codec or profile the GPU cannot decode), so one chain fits
 *   both.
 * - `bwdif_cuda`, the same deinterlacer as the CPU's, with the same options.
 * - `crop` on GPU frames only marks the rectangle (the frame's crop fields) and leaves the frame
 *   size alone; `scale_cuda` reads just that rectangle, so it always names the output size.
 *   scale_cuda works out the output's sample aspect ratio from the uncropped size, so `setsar`
 *   first multiplies it by (crop width × source height) / (crop height × source width): the
 *   result is the ratio the CPU's crop and scale give. An unknown ratio (0:1) is taken as square,
 *   which is how players show it.
 * - `scale_cuda` scales and converts to `format` (nv12 or p010) for NVENC.
 * `source` is the decoded frame size (the GPU path never runs for a rotated source: ffmpeg does
 * not turn GPU frames upright).
 */
export function cudaFilter(f: VideoFilters | undefined, format: CudaFormat, source: Size): string {
  const chain = ['hwupload'];
  if (f?.deinterlace === true) chain.push('bwdif_cuda=mode=send_frame:parity=auto:deint=all');
  const size = f?.scale ?? f?.crop;
  if (f?.crop) {
    const c = f.crop;
    const num = c.width * source.height;
    const den = c.height * source.width;
    const d = gcd(num, den);
    chain.push(`crop=w=${c.width}:h=${c.height}:x=${c.x}:y=${c.y}`);
    if (num !== den) chain.push(`setsar=r=sar*${num / d}/${den / d}:max=65535`);
  }
  chain.push(`scale_cuda=${size ? `w=${size.width}:h=${size.height}:` : ''}format=${format}`);
  return chain.join(',');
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

/** The plan's words for the filters: `deinterlace`, `crop to 1920x800 at 0,140`, `scale to 1280x534`. */
export function filterNotes(f: VideoFilters | undefined): string[] {
  if (!hasFilters(f)) return [];
  const notes: string[] = [];
  if (f.deinterlace === true) notes.push('deinterlace');
  if (f.crop) notes.push(`crop to ${f.crop.width}x${f.crop.height} at ${f.crop.x},${f.crop.y}`);
  if (f.scale) notes.push(`scale to ${f.scale.width}x${f.scale.height}`);
  return notes;
}

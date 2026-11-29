// A video stream's picture changes (StreamPlan.videoFilters): their checks, the ffmpeg filters
// each encode path runs them with, the size they leave and the plan's words for them. Internal to
// model/: code outside imports it through model.ts.
//
// Where the filters run, per path (docs/dev/engine.md, "Video filters"):
// - software, NVENC and VA-API: on the CPU (bwdif, crop, scale). NVENC decodes on the GPU but its
//   frames come back to system memory (render's gpuDeviceArgs sets no -hwaccel_output_format), so
//   the CPU filters see them as they see a software decode.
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

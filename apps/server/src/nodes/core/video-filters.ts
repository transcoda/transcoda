// Encode video's picture settings (max resolution, upscale, deinterlace, crop black bars) and what
// they plan for one video stream: the StreamPlan.videoFilters the render turns into ffmpeg filters on
// each encode path (engine/model/filters.ts).
import type { VideoDenoise, VideoFilters, VideoUpscaler } from '@transcoda/sdk';
import type { ProbeStream } from '@transcoda/shared';
import { z } from 'zod';
import { hasFilters, type Size, shownSize } from '../../engine/model/model.ts';
import type { CoreTools } from '../core-tools.ts';
import { OPTION_NEEDS } from './common.ts';
import { NodeHookError } from './stream-rules.ts';

const SHOW_WHEN = 'x-transcoda-show-when';

/** Each max resolution's box, landscape; a portrait picture fits the box turned on its side. */
const BOXES = {
  '2160p': { width: 3840, height: 2160 },
  '1440p': { width: 2560, height: 1440 },
  '1080p': { width: 1920, height: 1080 },
  '720p': { width: 1280, height: 720 },
  '576p': { width: 1024, height: 576 },
  '480p': { width: 854, height: 480 },
} as const satisfies Record<string, Size>;

const RESOLUTIONS = ['source', ...(Object.keys(BOXES) as (keyof typeof BOXES)[])] as const;

/** The boxes an upscale may fill; below 720p an upscale is not worth an encode. */
const UPSCALE_BOXES = ['720p', '1080p', '1440p', '2160p'] as const;

/**
 * An upscale runs only when the picture grows by at least this much in its box: closer to the box
 * it would cost an encode and look the same (#468: a 720p source upscaled to 1080p showed no
 * visible gain, an SD one did).
 */
export const MIN_UPSCALE = 1.3;

/**
 * Upscale methods. A method added later is a new value here, so saved settings stay valid.
 * FSRCNNX and Anime4K are shaders that libplacebo runs on a Vulkan GPU (engine/model/shaders.ts).
 */
const UPSCALE_METHODS = [
  'lanczos',
  'fsrcnnx',
  'anime4k',
] as const satisfies readonly VideoUpscaler[];

const DENOISE = ['off', 'light', 'medium'] as const satisfies readonly ('off' | VideoDenoise)[];

/** Shown while Upscale to is not off. */
const WHEN_UPSCALING = { [SHOW_WHEN]: { upscaleTo: [...UPSCALE_BOXES] } };

/** The smallest side a crop may leave. */
const MIN_SIDE = 16;

const cropSide = (side: string) =>
  z
    .number()
    .int()
    .min(0)
    .max(4320)
    .default(0)
    .meta({ description: `Crop ${side} (px)`, [SHOW_WHEN]: { crop: 'fixed' } });

/** The settings, spread into Encode video's schema after its rate settings. */
export const videoFilterSettings = {
  maxResolution: z
    .enum(RESOLUTIONS)
    .default('source')
    .describe(
      'Max resolution; a larger picture is scaled down to fit, keeping its shape; a smaller one is scaled up only by Upscale to',
    ),
  upscaleTo: z
    .enum(['off', ...UPSCALE_BOXES] as const)
    .default('off')
    .describe(
      'Upscale to; a picture at least 1.3× smaller than this box is scaled up to fit it, keeping its shape; a larger one is left as it is, and Max resolution caps the box',
    ),
  upscaleMethod: z
    .enum(UPSCALE_METHODS)
    .default('lanczos')
    .meta({
      description:
        'Upscale method; Lanczos runs on the CPU with any encoder; FSRCNNX (sharp, live action) and Anime4K (animation) are shaders that need a Vulkan GPU',
      ...WHEN_UPSCALING,
      [OPTION_NEEDS]: { fsrcnnx: 'vulkan', anime4k: 'vulkan' },
    }),
  denoise: z
    .enum(DENOISE)
    .default('off')
    .meta({
      description:
        'Denoise before scaling; removes grain and flicker before the picture is enlarged, light for a clean source, medium for old film and tape; only when the picture is upscaled',
      ...WHEN_UPSCALING,
    }),
  deinterlace: z
    .enum(['off', 'auto', 'always'])
    .default('off')
    .describe('Deinterlace; auto deinterlaces only video the file says is interlaced'),
  crop: z
    .enum(['off', 'auto', 'fixed'])
    .default('off')
    .describe(
      'Crop black bars; auto finds them in a few short samples of the file, fixed removes the pixels set below',
    ),
  cropTop: cropSide('top'),
  cropBottom: cropSide('bottom'),
  cropLeft: cropSide('left'),
  cropRight: cropSide('right'),
};

export type VideoFilterSettings = {
  [K in keyof typeof videoFilterSettings]: z.infer<(typeof videoFilterSettings)[K]>;
};

const even = (n: number) => n - (n % 2);

/** The size `size` scales down to inside the box (turned for a portrait picture); null: it fits. */
export function fitInside(size: Size, box: Size): Size | null {
  const portrait = size.height > size.width;
  const w = portrait ? box.height : box.width;
  const h = portrait ? box.width : box.height;
  const f = Math.min(w / size.width, h / size.height);
  if (f >= 1) return null;
  return {
    width: Math.max(2, 2 * Math.round((size.width * f) / 2)),
    height: Math.max(2, 2 * Math.round((size.height * f) / 2)),
  };
}

/**
 * The shape a player shows `size` at: its width stretched by the pixel shape. `src`'s
 * `sampleAspectRatio` is for the stored picture; a quarter-turned one is turned with it, so its
 * ratio applies upside down to the upright width.
 */
function displayShape(
  size: Size,
  src: Pick<ProbeStream, 'sampleAspectRatio' | 'rotation'>,
): { width: number; height: number } {
  const sar = src.sampleAspectRatio;
  if (!sar) return size;
  const quarter = Math.abs(Math.round(src.rotation ?? 0)) % 180 === 90;
  const ratio = quarter ? sar.den / sar.num : sar.num / sar.den;
  return { width: size.width * ratio, height: size.height };
}

/** `box`, turned for a portrait picture. */
function turnedBox(shape: { width: number; height: number }, box: Size): Size {
  return shape.height > shape.width ? { width: box.height, height: box.width } : box;
}

/**
 * The upscale of `size` (after any crop, before any scale) into `box`: the shape a player shows
 * (see displayShape) enlarged to fit the box, in even pixels, square. Null with the reason when it
 * would grow by less than MIN_UPSCALE.
 */
export function planUpscale(
  size: Size,
  src: Pick<ProbeStream, 'sampleAspectRatio' | 'rotation'>,
  box: Size,
): { scale: Size } | { skip: string } {
  const shape = displayShape(size, src);
  const b = turnedBox(shape, box);
  const f = Math.min(b.width / shape.width, b.height / shape.height);
  if (f < MIN_UPSCALE) {
    return {
      skip:
        f < 1
          ? `${size.width}x${size.height} is larger than ${b.width}x${b.height} → not upscaled`
          : `${size.width}x${size.height} is within ${MIN_UPSCALE}× of ${b.width}x${b.height} → not upscaled`,
    };
  }
  const side = (n: number, max: number) => Math.min(max, Math.max(2, 2 * Math.round((n * f) / 2)));
  return { scale: { width: side(shape.width, b.width), height: side(shape.height, b.height) } };
}

/** The fixed crop's rectangle, each side rounded down to even pixels; null when it removes nothing. */
export function fixedCrop(
  s: VideoFilterSettings,
  shown: Size,
): NonNullable<VideoFilters['crop']> | null {
  const top = even(s.cropTop);
  const bottom = even(s.cropBottom);
  const left = even(s.cropLeft);
  const right = even(s.cropRight);
  if (top + bottom + left + right === 0) return null;
  const width = even(shown.width - left - right);
  const height = even(shown.height - top - bottom);
  if (width < MIN_SIDE || height < MIN_SIDE) {
    throw new NodeHookError(
      `crop leaves no picture: ${shown.width}x${shown.height} less ${left}+${right} by ${top}+${bottom} pixels`,
    );
  }
  return { width, height, x: left, y: top };
}

/**
 * The picture changes the settings plan for `src` (null: a stream with no probe stream, such as
 * an added one), and the reason's words for each. Auto crop asks the engine (`core.detectCrop`);
 * a detection that cannot read the file fails the step as retryable, like Check source.
 */
export async function planVideoFilters(
  s: VideoFilterSettings,
  src: ProbeStream | undefined,
  core: CoreTools | undefined,
): Promise<{ filters: VideoFilters | undefined; notes: string[] }> {
  const filters: VideoFilters = {};
  const notes: string[] = [];
  if (s.deinterlace === 'always') {
    filters.deinterlace = true;
    notes.push('deinterlace');
  } else if (s.deinterlace === 'auto' && src?.interlaced === true) {
    filters.deinterlace = true;
    notes.push('interlaced → deinterlace');
  }
  const shown = src ? shownSize(src) : null;
  const sizeNeeded = s.crop !== 'off' || s.maxResolution !== 'source' || s.upscaleTo !== 'off';
  if (sizeNeeded && shown === null) {
    notes.push('video size unknown → not cropped or scaled');
    return { filters: hasFilters(filters) ? filters : undefined, notes };
  }
  let size = shown;
  if (s.crop === 'fixed' && shown) {
    const crop = fixedCrop(s, shown);
    if (crop) {
      filters.crop = crop;
      notes.push(`crop to ${crop.width}x${crop.height} at ${crop.x},${crop.y}`);
      size = crop;
    }
  } else if (s.crop === 'auto' && shown && src) {
    if (!core) throw new Error('crop detection is not available here');
    const r = await core.detectCrop(src.index);
    if (r.kind === 'error') {
      throw Object.assign(new Error(`crop detection failed: ${r.message}`), { retryable: true });
    }
    if (r.kind === 'found') {
      filters.crop = r.crop;
      notes.push(
        `black bars → crop to ${r.crop.width}x${r.crop.height} at ${r.crop.x},${r.crop.y}`,
      );
      size = r.crop;
    } else {
      notes.push('no black bars found');
    }
  }
  if (s.maxResolution !== 'source' && size) {
    const scale = fitInside(size, BOXES[s.maxResolution]);
    if (scale) {
      filters.scale = scale;
      notes.push(`${size.width}x${size.height} → scale to ${scale.width}x${scale.height}`);
    }
  }
  if (s.upscaleTo !== 'off' && size && src && !filters.scale) {
    upscale(s, size, src, filters, notes);
  }
  return { filters: hasFilters(filters) ? filters : undefined, notes };
}

/**
 * Upscale to's part of the plan, for a picture Max resolution did not scale down. Max resolution
 * wins: an upscale box larger than its box is cut to it, so the two never pull apart. The denoise
 * goes with the upscale and runs only when the picture is upscaled.
 */
function upscale(
  s: VideoFilterSettings,
  size: Size,
  src: ProbeStream,
  filters: VideoFilters,
  notes: string[],
): void {
  if (s.upscaleTo === 'off') return;
  let box: Size = BOXES[s.upscaleTo];
  if (s.maxResolution !== 'source') {
    const max = BOXES[s.maxResolution];
    if (max.height < box.height) {
      box = max;
      notes.push(`upscale to ${s.upscaleTo} capped at max resolution ${s.maxResolution}`);
    }
  }
  const up = planUpscale(size, src, box);
  if ('skip' in up) {
    notes.push(up.skip);
    return;
  }
  filters.scale = up.scale;
  filters.upscaler = s.upscaleMethod;
  if (s.denoise !== 'off') {
    filters.denoise = s.denoise;
    notes.push(`denoise ${s.denoise}`);
  }
  notes.push(
    `${size.width}x${size.height} → upscale to ${up.scale.width}x${up.scale.height} (${s.upscaleMethod})`,
  );
}

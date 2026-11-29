// Encode video's picture settings (max resolution, deinterlace, crop black bars) and what they
// plan for one video stream: the StreamPlan.videoFilters the render turns into ffmpeg filters on
// each encode path (engine/model/filters.ts).
import type { VideoFilters } from '@transcoda/sdk';
import type { ProbeStream } from '@transcoda/shared';
import { z } from 'zod';
import { hasFilters, type Size, shownSize } from '../../engine/model/model.ts';
import type { CoreTools } from '../core-tools.ts';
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
      'Max resolution; a larger picture is scaled down to fit, keeping its shape; a smaller one is never scaled up',
    ),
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
  const sizeNeeded = s.crop !== 'off' || s.maxResolution !== 'source';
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
  return { filters: hasFilters(filters) ? filters : undefined, notes };
}

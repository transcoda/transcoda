// Black-bar detection for Encode video's "Crop black bars: auto": ffmpeg's cropdetect over a few
// short samples spread through the file, on the CPU whatever the encoder. The crop it returns is
// then applied on every encode path (engine/model/filters.ts).
import type { Exec } from '../../capabilities/ffmpeg.ts';

export interface Crop {
  width: number;
  height: number;
  x: number;
  y: number;
}

/**
 * `found`: the part of the picture every sample keeps (the bars are removed). `none`: no bars, or
 * no sample with a picture to measure. `error`: ffmpeg could not read a sample.
 */
export type CropDetectResult =
  | { kind: 'found'; crop: Crop }
  | { kind: 'none' }
  | { kind: 'error'; message: string };

export interface CropDetectInput {
  path: string;
  ffmpegPath: string;
  /** The probe index of the video stream. */
  streamIndex: number;
  /** The picture as it is shown (rotated sources swapped). */
  width: number;
  height: number;
  durationSeconds: number;
  exec: Exec;
  signal?: AbortSignal;
}

/** Where the samples start, as parts of the duration: past opening titles, before the credits. */
const SAMPLE_AT = [0.1, 0.3, 0.5, 0.7, 0.9];
/** Seconds read per sample. */
const SAMPLE_SECONDS = 2;
/**
 * Brighter than this (a fraction of the format's range, so 8- and 10-bit sources alike) is
 * picture: 24 of 255, ffmpeg's own default for 8-bit.
 */
const LIMIT = 0.094;
/** A sample that keeps less than this part of the frame is a dark scene, not bars. */
const MIN_AREA = 0.1;

/** The cropdetect argv for one sample starting at `at` seconds. */
export function cropDetectArgs(input: CropDetectInput, at: number): string[] {
  return [
    '-nostdin',
    '-hide_banner',
    '-nostats',
    '-ss',
    at.toFixed(3),
    '-i',
    input.path,
    '-map',
    `0:${input.streamIndex}`,
    '-t',
    String(SAMPLE_SECONDS),
    '-vf',
    `cropdetect=limit=${LIMIT}:round=2:reset=0`,
    '-f',
    'null',
    '-',
  ];
}

/** The last `crop=w:h:x:y` cropdetect logged (its running answer for the sample); null without. */
export function lastCrop(stderr: string): Crop | null {
  let last: Crop | null = null;
  for (const m of stderr.matchAll(/crop=(-?\d+):(-?\d+):(-?\d+):(-?\d+)/g)) {
    last = { width: Number(m[1]), height: Number(m[2]), x: Number(m[3]), y: Number(m[4]) };
  }
  return last;
}

/**
 * The crop that keeps what any sample shows: the union of the samples' rectangles, widened to
 * even edges inside the frame. Samples with no picture (a black or near-black scene) are left
 * out. Null when no sample counts or nothing is cut off.
 */
export function combineCrops(crops: Crop[], width: number, height: number): Crop | null {
  const usable = crops.filter(
    (c) =>
      c.width > 0 &&
      c.height > 0 &&
      c.x >= 0 &&
      c.y >= 0 &&
      c.width * c.height >= MIN_AREA * width * height,
  );
  if (usable.length === 0) return null;
  const down = (n: number) => Math.max(0, n - (n % 2));
  const up = (n: number, max: number) => Math.min(max, n + (n % 2));
  const x1 = down(Math.min(...usable.map((c) => c.x)));
  const y1 = down(Math.min(...usable.map((c) => c.y)));
  const x2 = up(Math.max(...usable.map((c) => c.x + c.width)), width);
  const y2 = up(Math.max(...usable.map((c) => c.y + c.height)), height);
  // An odd frame side leaves an odd remainder: the crop stays even by giving up one more pixel.
  const w = x2 - x1 - ((x2 - x1) % 2);
  const h = y2 - y1 - ((y2 - y1) % 2);
  if (w < 2 || h < 2) return null;
  if (w >= width - (width % 2) && h >= height - (height % 2)) return null;
  return { width: w, height: h, x: x1, y: y1 };
}

/** Runs cropdetect on each sample in turn and combines what they found. */
export async function detectCrop(input: CropDetectInput): Promise<CropDetectResult> {
  const duration = Number.isFinite(input.durationSeconds) ? input.durationSeconds : 0;
  // A clip shorter than a few samples is read once from its start.
  const starts =
    duration > SAMPLE_SECONDS * SAMPLE_AT.length ? SAMPLE_AT.map((f) => f * duration) : [0];
  const crops: Crop[] = [];
  for (const at of starts) {
    let stderr: string;
    try {
      ({ stderr } = await input.exec(input.ffmpegPath, cropDetectArgs(input, at), {
        ...(input.signal ? { signal: input.signal } : {}),
      }));
    } catch (err) {
      if (input.signal?.aborted) throw err;
      const text = err instanceof Error ? err.message : String(err);
      return { kind: 'error', message: text.split('\n').at(-1)?.trim() || text };
    }
    const crop = lastCrop(stderr);
    if (crop) crops.push(crop);
  }
  const crop = combineCrops(crops, input.width, input.height);
  return crop ? { kind: 'found', crop } : { kind: 'none' };
}

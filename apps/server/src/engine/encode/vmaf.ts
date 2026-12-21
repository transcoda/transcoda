// Scoring an output's picture against its source with VMAF, run by the scoring ffmpeg
// (TRANSCODA_VMAF_FFMPEG_PATH; never the encoder). Rules in docs/dev/engine.md, "VMAF scoring".
//
// The score is taken at the output's geometry: the source gets the same deinterlace, crop and
// scale the encode ran (StreamPlan.videoFilters), then the output's size, so a cropped or scaled
// output is compared with the same picture and not with black bars or a different size.
//
// An upscale is scored by round trip instead (`roundtrip`): the result is scaled back down to the
// source's size and scored with the NEG model against the source after the plan's filters before
// the scale. Scoring it against an upscaled source would measure the encode only, and the default
// model rewards sharpening (docs/dev/engine.md, "Quality gate").
import { availableParallelism } from 'node:os';
import type { VideoFilters } from '@transcoda/sdk';
import type { Exec } from '../../capabilities/ffmpeg.ts';
import type { VmafModel } from '../../capabilities/vmaf.ts';
import { cpuFilterChain, type Size } from '../model/model.ts';
import { progressReader } from './progress.ts';

/** A part of the file to score: from `start` for `duration` seconds. */
export interface VmafSegment {
  start: number;
  duration: number;
  /**
   * A file that holds just this part, encoded from the source's `start` (a quality search's
   * sample): scored from its own beginning instead of the input's `distorted` file.
   */
  distorted?: string;
}

export interface VmafInput {
  /** The source file: the reference. */
  reference: string;
  /** The probe index of the source's video stream. */
  referenceStream: number;
  /** The encoded file: what is scored. */
  distorted: string;
  /** The probe index of the output's video stream. */
  distortedStream: number;
  /** The output's picture size as it is shown; the reference is brought to it. */
  size: Size;
  /** The picture changes the encode ran on the source (deinterlace, crop, scale). */
  filters?: VideoFilters;
  /** Sampled parts, or `full` for the whole file. */
  segments: VmafSegment[] | 'full';
  /**
   * Score an upscale by round trip: the result is scaled down to this size (the source's picture
   * after the plan's filters before the scale) with lanczos, and compared with the source at it,
   * with the NEG model. Absent: the reference is brought to `size`.
   */
  roundtrip?: Size;
  /** The file's duration, for progress on a full score; null when unknown. */
  durationSeconds: number | null;
}

export interface VmafScore {
  /** The mean VMAF over every scored frame (0–100). */
  score: number;
  model: VmafModel;
  /** `roundtrip` when the result was scaled back to the source's size to be scored. */
  mode: 'direct' | 'roundtrip';
  /** Each sampled segment's own mean, in order (one entry for a full score). */
  segments: { start: number; duration: number | null; score: number }[];
}

/**
 * The model for an output of `size`: the 4K model above 2560×1440 (it assumes a 4K screen at 1.5
 * picture heights), the default one, made for HD at 3 picture heights, below.
 */
export function vmafModelFor(size: Size): VmafModel {
  return size.width > 2560 || size.height > 1440 ? 'vmaf_4k_v0.6.1' : 'vmaf_v0.6.1';
}

/**
 * `count` segments of `length` seconds spread evenly over a file of `duration` seconds, each in the
 * middle of its slice of the file (past opening titles, before the credits). A file shorter than
 * the segments together is scored whole: one segment from 0.
 */
export function sampleSegments(duration: number, count: number, length: number): VmafSegment[] {
  if (!(duration > 0) || count < 1 || !(length > 0) || duration <= count * length) {
    return [{ start: 0, duration: Math.max(duration, 0) || length }];
  }
  const slice = duration / count;
  return Array.from({ length: count }, (_, i) => ({
    start: Math.round((i * slice + (slice - length) / 2) * 1000) / 1000,
    duration: length,
  }));
}

/** The threads libvmaf may use: every core, as the scoring pass has the machine to itself. */
const threads = (): number => Math.max(1, availableParallelism());

/** The model a score of `input` uses: NEG for a round trip, else by the output's size. */
export function modelOf(input: Pick<VmafInput, 'size' | 'roundtrip'>): VmafModel {
  return input.roundtrip ? 'vmaf_v0.6.1neg' : vmafModelFor(input.size);
}

/**
 * The encode's filters as the reference runs them: the scoring ffmpeg has no Vulkan device, so a
 * shader upscale is lanczos there (the plain upscale it is measured against).
 */
function referenceFilters(f: VideoFilters | undefined): VideoFilters | undefined {
  return f?.upscaler === undefined || f.upscaler === 'lanczos' ? f : { ...f, upscaler: 'lanczos' };
}

/**
 * The filter graph: both pictures from their first timestamp, both as 8-bit 4:2:0 (what the
 * models were trained on), then libvmaf with the distorted picture first. Directly, the reference
 * goes through the encode's filters and is scaled to the output size. In a round trip, the
 * reference goes through the encode's filters before the scale (deinterlace, crop, denoise) and
 * the result is scaled down to that size with lanczos; both get square pixels, so an anamorphic
 * source and its square upscale meet at the same size.
 */
export function vmafGraph(input: VmafInput, model: VmafModel): string {
  const { width, height } = input.size;
  const tail = ['setpts=PTS-STARTPTS', 'format=yuv420p'];
  const rt = input.roundtrip;
  const refChain = rt
    ? [
        cpuFilterChain(input.filters ? { ...input.filters, scale: undefined } : undefined),
        'setsar=1',
      ]
    : [
        cpuFilterChain(referenceFilters(input.filters)),
        `scale=w=${width}:h=${height}:flags=bicubic`,
      ];
  const distChain = rt ? [`scale=w=${rt.width}:h=${rt.height}:flags=lanczos`, 'setsar=1'] : [];
  return [
    `[0:${input.distortedStream}]${[...distChain, ...tail].join(',')}[dist]`,
    `[1:${input.referenceStream}]${[...refChain, ...tail].filter((f): f is string => f !== null).join(',')}[ref]`,
    `[dist][ref]libvmaf=model=version=${model}:n_threads=${threads()}`,
  ].join(';');
}

/** The scoring argv for one segment (null: the whole file). */
export function vmafArgs(
  input: VmafInput,
  model: VmafModel,
  segment: VmafSegment | null,
): string[] {
  const seek = (path: string): string[] =>
    segment === null
      ? ['-i', path]
      : ['-ss', segment.start.toFixed(3), '-t', segment.duration.toFixed(3), '-i', path];
  const distorted =
    segment?.distorted === undefined
      ? seek(input.distorted)
      : ['-t', segment.duration.toFixed(3), '-i', segment.distorted];
  return [
    '-nostdin',
    '-hide_banner',
    '-nostats',
    '-stats_period',
    '2',
    '-progress',
    'pipe:1',
    ...distorted,
    ...seek(input.reference),
    '-lavfi',
    vmafGraph(input, model),
    '-an',
    '-sn',
    '-dn',
    '-f',
    'null',
    '-',
  ];
}

/** The mean libvmaf prints at the end (`VMAF score: 93.42`), or null when there is none. */
export function parseVmafScore(stderr: string): number | null {
  const all = [...stderr.matchAll(/VMAF score: ([-+]?\d+(?:\.\d+)?)/g)];
  const last = all.at(-1)?.[1];
  if (last === undefined) return null;
  const n = Number(last);
  return Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : null;
}

export class VmafError extends Error {
  override name = 'VmafError';
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

/**
 * Scores `input` with the scoring ffmpeg, one run per segment (or one for the whole file).
 * `onProgress` gets the part done, 0 to 1. The overall score is the mean of the segments weighted
 * by their length. Throws a VmafError when ffmpeg prints no score; an abort rejects as the exec does.
 */
export async function scoreVmaf(
  input: VmafInput,
  deps: {
    ffmpegPath: string;
    exec: Exec;
    signal?: AbortSignal;
    onProgress?: (fraction: number) => void;
  },
): Promise<VmafScore> {
  const model = modelOf(input);
  const parts: (VmafSegment | null)[] = input.segments === 'full' ? [null] : input.segments;
  if (parts.length === 0) throw new VmafError('nothing to score: no segments');
  const results: VmafScore['segments'] = [];
  for (const [i, segment] of parts.entries()) {
    const length = segment?.duration ?? input.durationSeconds;
    const report = (done: number): void => deps.onProgress?.((i + done) / parts.length);
    const onStdout = progressReader((sample) => {
      if (length !== null && length > 0 && sample.outTimeSeconds !== null) {
        report(Math.min(1, sample.outTimeSeconds / length));
      }
    });
    let stderr: string;
    try {
      ({ stderr } = await deps.exec(deps.ffmpegPath, vmafArgs(input, model, segment), {
        onStdout,
        ...(deps.signal ? { signal: deps.signal } : {}),
        // A whole film scores at a few times real time at best: no fixed limit.
        timeoutMs: 0,
      }));
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') throw err;
      const tail = String((err as { stderr?: unknown } | null)?.stderr ?? '')
        .trim()
        .split('\n')
        .slice(-3)
        .join(' | ');
      throw new VmafError(`VMAF scoring failed${tail ? `: ${tail}` : ''}`);
    }
    const score = parseVmafScore(stderr);
    if (score === null) throw new VmafError('VMAF scoring printed no score');
    results.push({ start: segment?.start ?? 0, duration: segment?.duration ?? null, score });
    report(1);
  }
  const weights = results.map((r) => r.duration ?? 1);
  const total = weights.reduce((a, b) => a + b, 0);
  const mean = results.reduce((sum, r, i) => sum + r.score * (weights[i] ?? 0), 0) / total;
  return {
    score: round2(mean),
    model,
    mode: input.roundtrip ? 'roundtrip' : 'direct',
    segments: results.map((r) => ({ ...r, score: round2(r.score) })),
  };
}

// Encode video's VMAF mode: the range a search for the quality that reaches a VMAF score keeps to,
// and the next quality to try. Pure; the pipeline encodes and scores the samples
// (pipeline/quality-search.ts). Rules in docs/dev/engine.md, "Quality search".
import type { StreamPlan } from '@transcoda/sdk';

/**
 * Where the search may go on the node's quality scale (lower is better): `min` is the floor (the
 * best quality it will spend bits on), `max` the ceiling (the worst it accepts whatever the score
 * says), `start` the first try. H.264 and HEVC share the 0–51 scale of CRF, NVENC's QP/CQ and
 * Quick Sync's global quality; AV1 uses the 0–63 scale of the software encoders (VA-API's AV1 takes
 * it as 4 × the quality, see encoders.ts).
 */
export interface QualityRange {
  min: number;
  max: number;
  start: number;
}

const RANGES: Readonly<Record<string, QualityRange>> = {
  hevc: { min: 14, max: 38, start: 24 },
  h264: { min: 14, max: 38, start: 22 },
  av1: { min: 18, max: 52, start: 32 },
};

export function qualityRange(codec: string): QualityRange {
  return RANGES[codec] ?? (RANGES.hevc as QualityRange);
}

/** Tries at most: each one encodes and scores every sample. */
export const QUALITY_SEARCH_STEPS = 6;

/** The samples each try encodes and scores: five parts of six seconds, spread over the file. */
export const QUALITY_SEARCH_SAMPLES = { count: 5, seconds: 6 } as const;

/** One try: the quality and the VMAF its samples scored. */
export interface QualityTry {
  quality: number;
  vmaf: number;
}

/** VMAF lost per quality step when only one side of the target is known yet. */
const DEFAULT_SLOPE = 1;
/** The furthest one try moves from the last on one side of the target. */
const MAX_JUMP = 8;

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

/**
 * The highest quality number that reached the target (the smallest file), and the lowest one that
 * missed it above that: the answer lies between them.
 */
function bounds(target: number, tried: readonly QualityTry[]) {
  const passed = tried.filter((t) => t.vmaf >= target);
  const best = passed.reduce<QualityTry | null>(
    (a, t) => (a === null || t.quality > a.quality ? t : a),
    null,
  );
  const missed = tried.filter(
    (t) => t.vmaf < target && (best === null || t.quality > best.quality),
  );
  const miss = missed.reduce<QualityTry | null>(
    (a, t) => (a === null || t.quality < a.quality ? t : a),
    null,
  );
  return { best, miss };
}

/** VMAF lost per quality step between the two tries nearest `at` on its side (or the default). */
function slopeNear(tried: readonly QualityTry[], at: QualityTry): number {
  const others = tried
    .filter((t) => t.quality !== at.quality)
    .sort((a, b) => Math.abs(a.quality - at.quality) - Math.abs(b.quality - at.quality));
  const near = others[0];
  if (near === undefined) return DEFAULT_SLOPE;
  const slope = (near.vmaf - at.vmaf) / (at.quality - near.quality);
  return slope > 0.05 ? slope : DEFAULT_SLOPE;
}

/**
 * The next quality to try, or null when the search is done: the answer is pinned to one quality,
 * the floor missed or the ceiling passed, or QUALITY_SEARCH_STEPS tries are used. With tries on
 * both sides of the target it interpolates between them; with one side only it steps by the VMAF
 * still missing (or to spare) over the slope seen so far.
 */
export function nextQuality(
  range: QualityRange,
  target: number,
  tried: readonly QualityTry[],
): number | null {
  if (tried.length === 0) return clamp(range.start, range.min, range.max);
  if (tried.length >= QUALITY_SEARCH_STEPS) return null;
  const { best, miss } = bounds(target, tried);
  const lo = best?.quality ?? range.min - 1;
  const hi = miss?.quality ?? range.max + 1;
  if (hi - lo <= 1) return null;
  let guess: number;
  if (best !== null && miss !== null) {
    const span = best.vmaf - miss.vmaf;
    const at = span > 0 ? (best.vmaf - target) / span : 0.5;
    guess = Math.round(best.quality + at * (miss.quality - best.quality));
  } else if (best !== null) {
    // Every try passed: a higher number saves more.
    const step = Math.ceil((best.vmaf - target) / slopeNear(tried, best));
    guess = best.quality + clamp(step, 1, MAX_JUMP);
  } else {
    // Every try missed: a lower number looks better.
    const m = miss as QualityTry;
    const step = Math.ceil((target - m.vmaf) / slopeNear(tried, m));
    guess = m.quality - clamp(step, 1, MAX_JUMP);
  }
  const next = clamp(guess, lo + 1, hi - 1);
  return tried.some((t) => t.quality === next) ? null : next;
}

/** What a search found: the quality to encode at and whether it reached the target. */
export interface QualityPick {
  quality: number;
  vmaf: number;
  reached: boolean;
}

/**
 * The quality to encode at after the tries: the highest number that reached the target, else the
 * lowest number tried (the closest the search got; the floor when it got there). Null with no tries.
 */
export function pickQuality(target: number, tried: readonly QualityTry[]): QualityPick | null {
  const { best } = bounds(target, tried);
  if (best !== null) return { quality: best.quality, vmaf: best.vmaf, reached: true };
  const lowest = tried.reduce<QualityTry | null>(
    (a, t) => (a === null || t.quality < a.quality ? t : a),
    null,
  );
  return lowest === null ? null : { quality: lowest.quality, vmaf: lowest.vmaf, reached: false };
}

/**
 * A stream whose quality the engine still has to find: VMAF mode, not yet searched. Its argv
 * carries the search's first try until then (what a plan-only dry run shows).
 */
export const awaitsQualitySearch = (s: StreamPlan): boolean =>
  s.type === 'video' && s.mode === 'convert' && s.targetVmaf !== undefined && s.quality === null;

/** The quality the render gives a stream: its own, or the search's first try before the search. */
export function renderQuality(s: StreamPlan): number | null {
  if (s.quality !== null) return s.quality;
  return awaitsQualitySearch(s) ? qualityRange(s.codec).start : null;
}

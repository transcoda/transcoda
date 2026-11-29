// The measured "after / before" ratios the estimate rests on, by class: the source's video
// codec and resolution class, and the video encode's encoder and settings.
import type { MeasuredResult } from '../../db/repos/library-savings.ts';
import { parseSummary, resolutionClass } from '../../db/repos/library-stats.ts';
import { commandArgs, type EncodeSignature, signatureKey, signatureOf } from './signature.ts';

/**
 * The fewest measured results a class needs before it gets a range. Fewer say "not enough
 * results yet": with a handful of results the middle half of them is mostly noise.
 */
export const MIN_RESULTS = 5;

/** The newest measured results read; older ones were made by older settings more often. */
export const MEASURED_LIMIT = 5000;

/** The source side of a class: the main video stream's codec and resolution class. */
export interface SourceClass {
  codec: string;
  resolution: string | null;
}

export function classKey(source: SourceClass, signature: EncodeSignature): string {
  return [source.codec, source.resolution ?? '', signatureKey(signature)].join('\u0001');
}

/** One class's ratios, smallest first, and the quartiles a range is read from. */
export interface RatioClass {
  ratios: number[];
  /** The 25th, 50th and 75th percentiles; null below {@link MIN_RESULTS}. */
  quartiles: { q1: number; median: number; q3: number } | null;
}

/** The `q` quantile of sorted `values` (0 ≤ q ≤ 1), interpolated between neighbours. */
export function quantile(values: readonly number[], q: number): number {
  if (values.length === 0) return Number.NaN;
  const at = (values.length - 1) * q;
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  const a = values[lo] as number;
  const b = values[hi] as number;
  return a + (b - a) * (at - lo);
}

/** Each measured result's class, from its source probe's summary and its command line. */
export function ratioTable(results: readonly MeasuredResult[]): Map<string, RatioClass> {
  const byKey = new Map<string, number[]>();
  for (const r of results) {
    const video = parseSummary(r.sourceSummary)?.video;
    if (!video) continue;
    const signature = signatureOf(commandArgs(r.command));
    if (!signature) continue;
    const source = { codec: video.codec, resolution: resolutionClass(video.width, video.height) };
    const key = classKey(source, signature);
    const list = byKey.get(key);
    const ratio = r.afterBytes / r.beforeBytes;
    if (list) list.push(ratio);
    else byKey.set(key, [ratio]);
  }
  const table = new Map<string, RatioClass>();
  for (const [key, ratios] of byKey) {
    ratios.sort((a, b) => a - b);
    table.set(key, {
      ratios,
      quartiles:
        ratios.length < MIN_RESULTS
          ? null
          : {
              q1: quantile(ratios, 0.25),
              median: quantile(ratios, 0.5),
              q3: quantile(ratios, 0.75),
            },
    });
  }
  return table;
}

/**
 * The bytes a file of `size` saves at output ratio `ratio`, as the size gate before the replace
 * would let it: below the gate's minimum the original is kept (or only the track changes are
 * written, whose saving is not estimated), so it saves nothing. Without a gate a larger output
 * still replaces, and the saving is negative.
 */
export function savingAt(size: number, ratio: number, minSavingPercent: number | null): number {
  const saved = size * (1 - ratio);
  if (minSavingPercent !== null && (1 - ratio) * 100 < minSavingPercent) return 0;
  return saved;
}

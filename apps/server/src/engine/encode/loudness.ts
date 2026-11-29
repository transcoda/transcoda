// Reading what ffmpeg's loudnorm measured: the JSON block it prints on stderr at the end of the
// measure pass (`print_format=json`). See docs/dev/engine.md, "Loudness normalization".
import { type LoudnessMeasured, measurementUsable } from '../model/model.ts';

/** loudnorm's JSON keys for what it measured of its input, and the gain to the target. */
const KEYS = {
  integrated: 'input_i',
  truePeak: 'input_tp',
  range: 'input_lra',
  threshold: 'input_thresh',
  offset: 'target_offset',
} as const satisfies Record<keyof LoudnessMeasured, string>;

/** A log line's own text: ffmpeg's `[level]` and `[filter @ 0x…]` prefixes taken off. */
function bare(line: string): string {
  return line.replace(/^(?:\[[^\]]*\]\s*)+/, '').trim();
}

/** A measured value as loudnorm prints it (`"-21.84"`, `"-inf"`); NaN for anything else. */
function value(v: unknown): number {
  if (typeof v !== 'string' || !/^\s*[-+]?(?:\d+(?:\.\d+)?|inf)\s*$/i.test(v)) return Number.NaN;
  const t = v.trim().toLowerCase();
  if (t.endsWith('inf')) return t.startsWith('-') ? -Infinity : Infinity;
  return Number(t);
}

/**
 * What the last loudnorm JSON block in `lines` (the measure pass's stderr) measured; `silent` when
 * the block is there but holds values loudnorm cannot take back as measured ones (a silent track
 * measures `-inf`); null when there is no such block, or it does not parse.
 */
export function parseLoudnorm(lines: readonly string[]): LoudnessMeasured | 'silent' | null {
  const text = lines.map(bare);
  const end = text.lastIndexOf('}');
  if (end < 0) return null;
  const start = text.lastIndexOf('{', end);
  if (start < 0) return null;
  let json: unknown;
  try {
    json = JSON.parse(text.slice(start, end + 1).join('\n'));
  } catch {
    return null;
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return null;
  const record = json as Record<string, unknown>;
  if (!Object.values(KEYS).every((k) => Object.hasOwn(record, k))) return null;
  const measured = Object.fromEntries(
    Object.entries(KEYS).map(([field, key]) => [field, value(record[key])]),
  ) as unknown as LoudnessMeasured;
  return measurementUsable(measured) ? measured : 'silent';
}

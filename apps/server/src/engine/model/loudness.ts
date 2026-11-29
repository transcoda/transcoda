// Two-pass loudness normalization (EBU R128, ffmpeg's `loudnorm`): the measure pass's argv, the
// encode's filter chain with the measured values, and the key that pairs a stream with its
// measurement. Internal to model/: code outside imports it through model.ts. The rules are in
// docs/dev/engine.md, "Loudness normalization".
import type { LoudnessTarget, StreamPlan } from '@transcoda/sdk';

/** What the measure pass found for a track (loudnorm's `input_*` and `target_offset`). */
export interface LoudnessMeasured {
  integrated: number;
  truePeak: number;
  range: number;
  threshold: number;
  offset: number;
}

/**
 * Per measured stream (`loudnessKey`): its measurement, or null when the track could not be
 * measured (silence): it is then normalized in one pass, with no measured values.
 */
export type LoudnessMeasurements = ReadonlyMap<string, LoudnessMeasured | null>;

/**
 * The bounds ffmpeg's loudnorm takes (`ffmpeg -h filter=loudnorm`, 8 and 9 alike). A target or
 * measured value outside them would fail the encode, so the render refuses it first.
 */
const TARGET_BOUNDS = {
  integrated: [-70, -5],
  truePeak: [-9, 0],
  range: [1, 50],
} as const satisfies Record<keyof LoudnessTarget, readonly [number, number]>;

const MEASURED_BOUNDS = {
  integrated: [-99, 0],
  truePeak: [-99, 99],
  range: [0, 99],
  threshold: [-99, 0],
  offset: [-99, 99],
} as const satisfies Record<keyof LoudnessMeasured, readonly [number, number]>;

/**
 * The rate the normalized track is written at. loudnorm's dynamic mode works (and outputs) at
 * 192 kHz, which AAC, AC-3 and Opus cannot take; 48 kHz is the rate video audio uses and every
 * one of them writes.
 */
const LOUDNESS_SAMPLE_RATE = 48_000;

const inRange = (n: unknown, [min, max]: readonly [number, number]): n is number =>
  typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max;

/** The stream's targets when they are numbers loudnorm takes; else a message why not. */
export function checkLoudnessTarget(t: LoudnessTarget): string | null {
  if (typeof t !== 'object' || t === null) return 'loudness must name its targets';
  for (const [k, bounds] of Object.entries(TARGET_BOUNDS) as [
    keyof LoudnessTarget,
    readonly [number, number],
  ][]) {
    if (!inRange(t[k], bounds)) {
      return `loudness ${k} must be a number from ${bounds[0]} to ${bounds[1]}`;
    }
  }
  return null;
}

/** Whether a measurement holds only values loudnorm takes as measured ones. */
export function measurementUsable(m: LoudnessMeasured): boolean {
  return (Object.entries(MEASURED_BOUNDS) as [keyof LoudnessMeasured, [number, number]][]).every(
    ([k, bounds]) => inRange(m[k], bounds),
  );
}

/**
 * Which measurement a stream needs: the same source track, downmixed the same way, to the same
 * targets measures the same (the target offset depends on the targets).
 */
export function loudnessKey(s: StreamPlan): string {
  const t = s.loudness;
  return [
    s.input ?? 0,
    s.sourceIndex,
    s.channels ?? 'source',
    t?.integrated,
    t?.truePeak,
    t?.range,
  ].join(':');
}

/** The streams the render normalizes: kept, converted audio with a loudness target. */
export function loudnessStreams(streams: readonly StreamPlan[]): StreamPlan[] {
  return streams.filter((s) => s.keep && s.type === 'audio' && s.loudness !== undefined);
}

/** ffmpeg's number text: at most two decimals, no exponent. */
const num = (n: number) => String(Math.round(n * 100) / 100);

/** The downmix before loudnorm, so it measures and normalizes what is written (`-ac` runs after). */
function layoutFilter(channels: number | null): string[] {
  if (channels === 1) return ['aformat=channel_layouts=mono'];
  if (channels === 2) return ['aformat=channel_layouts=stereo'];
  return [];
}

function targetOptions(t: LoudnessTarget): string {
  return `I=${num(t.integrated)}:TP=${num(t.truePeak)}:LRA=${num(t.range)}`;
}

/**
 * The encode's filter chain for a normalized stream: the downmix, loudnorm with the measured values
 * (linear when the gain fits under the true peak and the range, which loudnorm decides; dynamic
 * otherwise), then back to 48 kHz. Without a measurement (a plan that has not measured yet, or a
 * silent track) loudnorm runs in one pass on its own.
 */
export function loudnessFilter(s: StreamPlan, measured: LoudnessMeasured | null): string {
  const t = s.loudness as LoudnessTarget;
  const m =
    measured === null
      ? ''
      : `:measured_I=${num(measured.integrated)}:measured_TP=${num(measured.truePeak)}` +
        `:measured_LRA=${num(measured.range)}:measured_thresh=${num(measured.threshold)}` +
        `:offset=${num(measured.offset)}:linear=true`;
  return [
    ...layoutFilter(s.channels),
    `loudnorm=${targetOptions(t)}${m}`,
    `aresample=${LOUDNESS_SAMPLE_RATE}`,
  ].join(',');
}

/**
 * The measure pass for `s` (absolute `input`): its source track, downmixed as the encode will,
 * through loudnorm, which prints what it measured as JSON on stderr at the end. Nothing is
 * written; `-progress pipe:1` reports how far it read.
 */
export function loudnessMeasureArgs(input: string, s: StreamPlan): string[] {
  const t = s.loudness as LoudnessTarget;
  return [
    '-nostdin',
    '-hide_banner',
    '-nostats',
    '-progress',
    'pipe:1',
    '-loglevel',
    'info',
    '-i',
    input,
    '-map',
    `0:${s.sourceIndex}`,
    '-filter:a',
    [...layoutFilter(s.channels), `loudnorm=${targetOptions(t)}:print_format=json`].join(','),
    '-f',
    'null',
    '-',
  ];
}

// What a plugin build hook changed in the model: the extra input files, subtitle files to write
// and loudness targets it must leave alone, and the video encoders it picked.
import type { BuildModel } from '@transcoda/sdk';
import { type AutoPick, isExtraStream } from '../model/model.ts';

/**
 * What a plugin build hook must leave alone: the extra input files and which streams read them.
 * Extra-stream pairs are sorted so a re-sorted array is not a change; source streams are checked
 * apart (none may read an input), so dropping or re-ordering them is not one either.
 */
function inputFilesOf(model: BuildModel): string {
  return JSON.stringify([
    model.extraInputs ?? [],
    model.streams
      .filter(isExtraStream)
      .map((s) => [s.sourceIndex, s.input])
      .sort((a, b) => (a[0] ?? 0) - (b[0] ?? 0)),
  ]);
}

/** A stream that is not from an extra input must not claim an `input` (a re-pointed stream). */
function repointsSourceStream(model: BuildModel): boolean {
  return model.streams.some((s) => !isExtraStream(s) && (s.input ?? 0) !== 0);
}

/**
 * The kept video streams in convert mode that `after` encodes differently from `before`: a new
 * encoder, or newly converted. Streams match by source index and input file.
 */
export function picksOf(before: BuildModel, after: BuildModel): AutoPick[] {
  const picks: AutoPick[] = [];
  for (const s of after.streams) {
    if (!(s.keep && s.type === 'video' && s.mode === 'convert' && s.encoder !== null)) continue;
    const input = s.input ?? 0;
    const was = before.streams.find(
      (b) => b.sourceIndex === s.sourceIndex && (b.input ?? 0) === input,
    );
    if (was?.mode === 'convert' && was.encoder === s.encoder) continue;
    picks.push({ sourceIndex: s.sourceIndex, input, encoder: s.encoder });
  }
  return picks;
}

/**
 * Whether `after` adds or changes a stream's loudness targets (`StreamPlan.loudness`, core's Encode
 * audio only): every normalized stream after the hook must be one before it, same source and same
 * targets. Dropping such a stream, or taking it out, is not a change.
 */
function changesLoudness(before: BuildModel, after: BuildModel): boolean {
  const sig = (s: BuildModel['streams'][number]) =>
    `${s.input ?? 0}#${s.sourceIndex}:${JSON.stringify(s.loudness)}`;
  const pool = before.streams.filter((s) => s.loudness !== undefined).map(sig);
  for (const s of after.streams) {
    if (s.loudness === undefined) continue;
    const at = pool.indexOf(sig(s));
    if (at < 0) return true;
    pool.splice(at, 1);
  }
  return false;
}

/**
 * What a plugin build hook must leave alone, read before it runs; the check returns why the hook's
 * model is refused (null: it is not). Only core nodes choose input files (a plugin could otherwise
 * make ffmpeg read any path), set loudness targets (a pass over the source of their own) and
 * choose subtitle files to write (a plugin could otherwise name any file in the library).
 */
export function pluginGuard(before: BuildModel): (after: BuildModel) => string | null {
  const files = inputFilesOf(before);
  const sidecars = JSON.stringify(before.sidecarOutputs ?? []);
  return (after) => {
    if (inputFilesOf(after) !== files || repointsSourceStream(after)) {
      return 'plugin build hooks cannot change input files';
    }
    if (JSON.stringify(after.sidecarOutputs ?? []) !== sidecars) {
      return 'plugin build hooks cannot change subtitle files to write';
    }
    if (changesLoudness(before, after)) {
      return 'plugin build hooks cannot change loudness normalization';
    }
    return null;
  };
}

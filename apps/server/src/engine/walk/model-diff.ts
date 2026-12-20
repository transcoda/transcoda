// What a plugin build hook changed in the model: the fields, extra input files, subtitle files to
// write and loudness targets it must leave alone, and the video encoders it picked.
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
 * Whether `after` adds or changes a stream field only core nodes set: loudness targets
 * (`StreamPlan.loudness`, core's Encode audio) or a Dolby Vision conversion
 * (`StreamPlan.dolbyVision`, core's Convert Dolby Vision). Every stream with the field after the
 * hook must be one before it, same source and same value. Dropping such a stream, or taking the
 * field out, is not a change.
 */
function changesCoreField(
  before: BuildModel,
  after: BuildModel,
  field: 'loudness' | 'dolbyVision',
): boolean {
  const sig = (s: BuildModel['streams'][number]) =>
    `${s.input ?? 0}#${s.sourceIndex}:${JSON.stringify(s[field])}`;
  const pool = before.streams.filter((s) => s[field] !== undefined).map(sig);
  for (const s of after.streams) {
    if (s[field] === undefined) continue;
    const at = pool.indexOf(sig(s));
    if (at < 0) return true;
    pool.splice(at, 1);
  }
  return false;
}

/**
 * The model fields a plugin build hook may change. Extra inputs and subtitle files to write have
 * checks of their own (a core node's are kept as they are); every other field, ffmpeg's global
 * and input options among them and any field added later, must come back as the hook got it.
 */
const PLUGIN_FIELDS: ReadonlySet<string> = new Set([
  'container',
  'streams',
  'targets',
  'extraInputs',
  'sidecarOutputs',
]);

/** The fields a plugin build hook must leave alone, by name; a missing field counts as unset. */
function fixedFieldsOf(model: BuildModel): string {
  const fields = Object.entries(model as unknown as Record<string, unknown>)
    .filter(([k, v]) => !PLUGIN_FIELDS.has(k) && v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return JSON.stringify(fields);
}

/**
 * What a plugin build hook must leave alone, read before it runs; the check returns why the hook's
 * model is refused (null: it is not). Only core nodes choose input files (a plugin could otherwise
 * make ffmpeg read any path), set loudness targets or a Dolby Vision conversion (a pass over the source of their own), choose
 * subtitle files to write (a plugin could otherwise name any file in the library) and set ffmpeg's
 * global and input options (which reach past the output file). A plugin changes the container,
 * the targets and the streams only.
 */
export function pluginGuard(before: BuildModel): (after: BuildModel) => string | null {
  const files = inputFilesOf(before);
  const sidecars = JSON.stringify(before.sidecarOutputs ?? []);
  const fixed = fixedFieldsOf(before);
  const args = JSON.stringify([before.globalArgs, before.inputArgs]);
  return (after) => {
    if (inputFilesOf(after) !== files || repointsSourceStream(after)) {
      return 'plugin build hooks cannot change input files';
    }
    if (JSON.stringify(after.sidecarOutputs ?? []) !== sidecars) {
      return 'plugin build hooks cannot change subtitle files to write';
    }
    if (JSON.stringify([after.globalArgs, after.inputArgs]) !== args) {
      return "plugin build hooks cannot change ffmpeg's global or input options";
    }
    if (fixedFieldsOf(after) !== fixed) {
      return 'plugin build hooks can change only the container, the targets and the streams';
    }
    if (changesCoreField(before, after, 'loudness')) {
      return 'plugin build hooks cannot change loudness normalization';
    }
    if (changesCoreField(before, after, 'dolbyVision')) {
      return 'plugin build hooks cannot change a Dolby Vision conversion';
    }
    return null;
  };
}

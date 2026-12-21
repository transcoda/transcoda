// The per-stream build model: the identity model of a probed file, identity checks, a readable
// diff against the probe, and encoder resolution. The entry of model/: code outside imports the
// rest of the folder (render, encoders, targets, retarget, fallback, changes) through the
// re-exports here.
import type { BuildModel, ProbeResult, StreamPlan } from '@transcoda/sdk';
import { isPicture, type ProbeStream } from '@transcoda/shared';
import { dolbyVisionNote } from './dolby-vision.ts';
import { filterNotes } from './filters.ts';
import { sidecarOutputLines } from './sidecar-outputs.ts';
import {
  containerCanHold,
  coverFile,
  extraInputOf,
  isExtraStream,
  isMkvCover,
  kept,
} from './streams.ts';

export { modelChanges } from './changes.ts';
export {
  dolbyVisionExtractArgs,
  dolbyVisionFile,
  dolbyVisionStreams,
  doviToolConvertArgs,
  mkvmergeArgs,
} from './dolby-vision.ts';
export { VIDEO_ENCODERS, yuv420Depth } from './encoders.ts';
export { ffmpegFailure, looksLikeGpuFailure, softwareFallback } from './fallback.ts';
export { cpuFilterChain, filteredSize, hasFilters, type Size, shownSize } from './filters.ts';
export {
  type LoudnessMeasured,
  type LoudnessMeasurements,
  loudnessKey,
  loudnessMeasureArgs,
  loudnessStreams,
  measurementUsable,
} from './loudness.ts';
export {
  type EncodeFiles,
  isPlaceholder,
  type RenderedArgs,
  resolveArgs,
} from './placeholders.ts';
export {
  awaitsQualitySearch,
  nextQuality,
  pickQuality,
  QUALITY_SEARCH_SAMPLES,
  QUALITY_SEARCH_STEPS,
  type QualityTry,
  qualityRange,
} from './quality-target.ts';
export {
  coverExtractArgs,
  deviceVendor,
  outputExtension,
  type RenderDevice,
  RenderError,
  type RenderInput,
  renderArgs,
  renderCommandLine,
  renderEncodeArgs,
  renderEncoders,
  streamCodecArgs,
} from './render.ts';
export { type AutoPick, autoStreams, retarget } from './retarget.ts';
export {
  isShaderUpscaler,
  SHADER_FILES,
  SHADER_NAMES,
  type ShaderGpu,
  type ShaderSetup,
  vulkanInitArgs,
} from './shaders.ts';
export {
  isPlainFileName,
  sidecarExtractArgs,
  sidecarFormatOf,
  sidecarTempPath,
} from './sidecar-outputs.ts';
export {
  containerCanHold,
  coverFile,
  extraInputOf,
  isExtraStream,
  isMkvCover,
  kept,
} from './streams.ts';
export {
  checkEncodeAudioSettings,
  checkEncodeVideoSettings,
  checkRemuxSettings,
  containerPlaysOn,
  defaultTracks,
  planIssues,
  streamLabel,
  streamPlaysOn,
  type TargetIssue,
  targetWarnings,
} from './targets.ts';

/**
 * The model that rewrites nothing: every stream kept in copy mode, in probe order, with its
 * metadata and dispositions. Only mkv and mp4 are written; any other container maps to mkv, so a
 * ts/avi/mov/… input is never an identity model (a remux is a real change).
 */
export function modelFromProbe(probe: ProbeResult): BuildModel {
  const model: BuildModel = {
    container: probe.container === 'mp4' ? 'mp4' : 'mkv',
    streams: probe.streams.map((s, order) => ({
      sourceIndex: s.index,
      type: s.type,
      keep: true,
      mode: 'copy',
      codec: s.codec,
      encoder: null,
      quality: null,
      preset: null,
      bitrateKbps: null,
      channels: null,
      profile: null,
      pixelFormat: null,
      language: s.language,
      title: s.title,
      default: s.default,
      forced: s.forced,
      attachedPic: s.attachedPic,
      dispositions: [...s.dispositions],
      order,
    })),
    targets: [],
    inputArgs: [],
    globalArgs: [],
  };
  // mkv and mp4 inputs always fit; a ts/avi/mov input written as mkv may carry streams that do not.
  if (probe.container !== model.container) fitToContainer(model);
  return model;
}

/** Text subtitle codecs ffmpeg converts to `mov_text` (mp4) or `subrip` (mkv). */
export const TEXT_SUBTITLES: ReadonlySet<string> = new Set([
  'subrip',
  'ass',
  'ssa',
  'webvtt',
  'text',
  'mov_text',
]);

/**
 * Makes the kept streams fit the model's container, in place: text subtitles convert to the
 * container's text format; anything else the container cannot hold is dropped (the diff says
 * `container can't hold it`), so a muxer never refuses the output.
 */
export function fitToContainer(model: BuildModel): {
  converted: StreamPlan[];
  dropped: StreamPlan[];
} {
  const textCodec = model.container === 'mp4' ? 'mov_text' : 'subrip';
  const converted: StreamPlan[] = [];
  const dropped: StreamPlan[] = [];
  for (const s of kept(model)) {
    if (containerCanHold(model.container, s)) continue;
    if (s.type === 'subtitle' && TEXT_SUBTITLES.has(s.codec)) {
      Object.assign(s, { mode: 'convert', codec: textCodec, encoder: null });
      converted.push(s);
    } else {
      s.keep = false;
      dropped.push(s);
    }
  }
  return { converted, dropped };
}

/**
 * Puts every kept picture (isPicture: a cover, a poster, an image stored as a video track) that a
 * node set to convert back to copy, in place, and returns a plan note per stream it changed. An
 * encoder holds a picture's single frame until the input ends, and the muxer then keeps every
 * packet of the other streams in memory and writes nothing (a 12 hour job grew to gigabytes
 * with an empty output), so a picture is never encoded, whatever a node or plugin asked for.
 */
export function copyPictures(model: BuildModel, probe: ProbeResult): Map<StreamPlan, string> {
  const notes = new Map<StreamPlan, string>();
  for (const s of kept(model)) {
    if (s.type !== 'video' || s.mode !== 'convert' || isExtraStream(s)) continue;
    const src = probe.streams.find((p) => p.index === s.sourceIndex);
    if (!src || !isPicture(src, probe.streams)) continue;
    Object.assign(s, {
      mode: 'copy',
      codec: src.codec,
      encoder: null,
      quality: null,
      preset: null,
      bitrateKbps: null,
      channels: null,
      profile: null,
      pixelFormat: null,
      videoFilters: undefined,
    });
    notes.set(s, 'a picture, copied: pictures are never encoded');
  }
  return notes;
}

/**
 * Kept streams in the order the output file has them: `kept` order, except that mkv covers come
 * last (attachments follow every mapped stream). Verify compares the output against this order.
 */
export function outputOrder(model: BuildModel): StreamPlan[] {
  const out = kept(model);
  return [...out.filter((s) => !isMkvCover(model, s)), ...out.filter((s) => isMkvCover(model, s))];
}

export function streamsOf(model: BuildModel, type: StreamPlan['type']): StreamPlan[] {
  return kept(model).filter((s) => s.type === type);
}

function sameSet(a: string[], b: string[]): boolean {
  return a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');
}

/**
 * For each kept non-data stream whose position among the kept non-data streams differs from its
 * rank in source order, the output index it is written at. Data streams never count as moved and
 * never make another stream count as moved (isIdentity ignores them too).
 */
function moves(model: BuildModel): Map<number, number> {
  const out = outputOrder(model);
  // An mkv cover is always written last, as an attachment; that is not a move.
  // Streams from extra inputs have no source rank; they are additions, never moves.
  const media = out.filter((s) => s.type !== 'data' && !isMkvCover(model, s) && !isExtraStream(s));
  const bySource = [...media].sort((a, b) => a.sourceIndex - b.sourceIndex);
  const moved = new Map<number, number>();
  media.forEach((s, rank) => {
    if (bySource[rank] !== s) moved.set(s.sourceIndex, out.indexOf(s));
  });
  return moved;
}

/**
 * True when writing the model would reproduce the file: same container, every probe stream kept,
 * every non-data stream in copy mode (and no Dolby Vision conversion), in the same relative order,
 * with unchanged language, title, flags and dispositions, no kept stream that the probe does not have, and no subtitle file to
 * write next to it. An explicit drop of a data stream is a change; a data stream's mode and
 * position are not (it is always copied).
 */
export function isIdentity(model: BuildModel, probe: ProbeResult): boolean {
  // Subtitle files to write are a change, even when the video itself stays as it is.
  return (model.sidecarOutputs ?? []).length === 0 && sameVideo(model, probe);
}

/**
 * True when the model's only change is writing subtitle files next to the video: the video itself
 * would come out as it is ({@link isIdentity} without the files). Such a job extracts the files
 * from the source and leaves the video alone: no remux, no replace (docs/dev/engine.md, "Subtitle
 * files written next to the video").
 */
export function writesOnlySidecars(model: BuildModel, probe: ProbeResult): boolean {
  // ffmpeg options a plugin added apply to a remux only: with them, the video is written.
  return (
    (model.sidecarOutputs ?? []).length > 0 &&
    model.globalArgs.length === 0 &&
    model.inputArgs.length === 0 &&
    sameVideo(model, probe)
  );
}

/** {@link isIdentity}, leaving the subtitle files to write out of it. */
function sameVideo(model: BuildModel, probe: ProbeResult): boolean {
  if (model.container !== probe.container) return false;
  // A track embedded from a file next to the video is an addition, whatever its index.
  if (kept(model).some(isExtraStream)) return false;
  const plans = new Map(model.streams.map((s) => [s.sourceIndex, s]));
  for (const p of probe.streams) {
    const s = plans.get(p.index);
    if (!s?.keep) return false;
    // A kept data stream is always copied as it is; only dropping one changes the file.
    if (p.type === 'data') continue;
    if (s.mode !== 'copy' || s.dolbyVision !== undefined || metadataChanges(s, p).length > 0) {
      return false;
    }
  }
  const known = new Set(probe.streams.map((p) => p.index));
  if (kept(model).some((s) => !known.has(s.sourceIndex))) return false;
  const order = kept(model)
    .filter((s) => s.type !== 'data')
    .map((s) => s.sourceIndex);
  return order.every((index, i) => i === 0 || (order[i - 1] ?? -1) < index);
}

function lang(language: string | null): string {
  return language ?? 'und';
}

/** Language, title, flag and disposition changes of a kept stream, as diff fragments. */
function metadataChanges(s: StreamPlan, p: ProbeStream): string[] {
  const changes: string[] = [];
  if (s.language !== p.language) changes.push(`language ${lang(p.language)}→${lang(s.language)}`);
  if (s.title !== p.title) changes.push(s.title === null ? 'title cleared' : `title "${s.title}"`);
  const flag = (name: string, now: boolean, before: boolean) => {
    if (now !== before) changes.push(now ? name : `not ${name}`);
  };
  flag('default', s.default, p.default);
  flag('forced', s.forced, p.forced);
  flag('attached_pic', s.attachedPic, p.attachedPic);
  if (!sameSet(s.dispositions, p.dispositions)) {
    for (const d of s.dispositions) if (!p.dispositions.includes(d)) changes.push(`+${d}`);
    for (const d of p.dispositions) if (!s.dispositions.includes(d)) changes.push(`-${d}`);
  }
  return changes;
}

/**
 * `libx265 crf 24 medium main10 yuv420p10le`, `aac 160k 2ch`, `mov_text`. The job page reads this
 * back (`parseConversion` in packages/shared/src/engine/conversion.ts, used by the web's
 * jobs/compare-job.ts): change the format there too (model.test.ts round-trips it).
 */
export function conversion(s: StreamPlan): string {
  const parts = [s.encoder ?? s.codec];
  // A video quality with a bitrate is capped quality: the bitrate is a ceiling, not a target.
  const capped =
    s.type === 'video' &&
    (s.quality !== null || s.targetVmaf !== undefined) &&
    s.bitrateKbps !== null;
  if (s.quality !== null) parts.push(`${qualityName(s.encoder, capped)} ${s.quality}`);
  // VMAF mode before the search: the target stands where the quality will be.
  else if (s.type === 'video' && s.targetVmaf !== undefined) parts.push(`vmaf ${s.targetVmaf}`);
  if (s.preset !== null) parts.push(s.preset);
  if (s.profile !== null) parts.push(s.profile);
  if (s.bitrateKbps !== null) parts.push(`${capped ? 'max ' : ''}${s.bitrateKbps}k`);
  if (s.channels !== null) parts.push(`${s.channels}ch`);
  if (s.pixelFormat !== null) parts.push(s.pixelFormat);
  return parts.join(' ');
}

/**
 * The quality option's name in diffs and reasons. Capped (render's quality with a bitrate), NVENC
 * encodes VBR with a constant-quality target (cq) and VAAPI asks for QVBR (a quality level, q).
 */
export function qualityName(encoder: string | null, capped = false): string {
  if (encoder === null) return 'q';
  if (encoder.endsWith('_nvenc')) return capped ? 'cq' : 'qp';
  if (encoder.endsWith('_vaapi')) return capped ? 'q' : 'qp';
  if (encoder.endsWith('_qsv')) return 'q';
  return 'crf';
}

/** `loudness normalized to -16 LUFS (true peak -2 dBTP, range 11 LU, two passes)`. */
function loudnessNote(t: NonNullable<StreamPlan['loudness']>): string {
  return `loudness normalized to ${t.integrated} LUFS (true peak ${t.truePeak} dBTP, range ${t.range} LU, two passes)`;
}

/** `quality for VMAF 95 decided while encoding`, or `quality chosen for VMAF 95` once searched. */
function targetVmafNote(s: StreamPlan): string {
  return s.quality === null
    ? `quality for VMAF ${s.targetVmaf} decided while encoding`
    : `quality chosen for VMAF ${s.targetVmaf}`;
}

/**
 * Human-readable changes from the probe to the model: the container change first, then each
 * dropped stream (source order, data streams included), then one line per changed kept non-data
 * stream in output order. Streams are named `<type> #<probe index>`. Data streams are always
 * copied, so beyond a drop they have nothing to report.
 */
export function diffFromProbe(model: BuildModel, probe: ProbeResult): string[] {
  const lines: string[] = [];
  if (model.container !== probe.container) {
    lines.push(`container: ${probe.container} → ${model.container}`);
  }
  const plans = new Map(model.streams.map((s) => [s.sourceIndex, s]));
  for (const p of probe.streams) {
    const s = plans.get(p.index);
    if (!s?.keep) {
      // A node's own reason for the drop stands in for the language.
      const why = s?.dropReason ?? p.language;
      const notes = [
        ...(why ? [why] : []),
        ...(containerCanHold(model.container, p) ? [] : ["container can't hold it"]),
      ];
      lines.push(`drop ${p.type} #${p.index}${notes.length > 0 ? ` (${notes.join(', ')})` : ''}`);
    }
  }
  const probes = new Map(probe.streams.map((p) => [p.index, p]));
  const moved = moves(model);
  for (const s of kept(model)) {
    const p = isExtraStream(s) ? undefined : probes.get(s.sourceIndex);
    if (!p || p.type === 'data') continue;
    const changes: string[] = [];
    if (s.mode === 'convert') {
      changes.push(`convert ${p.codec}→${s.codec} (${conversion(s)})`);
      if (s.type === 'video') changes.push(...filterNotes(s.videoFilters));
      if (s.type === 'video' && s.targetVmaf !== undefined) changes.push(targetVmafNote(s));
    }
    if (s.loudness !== undefined) changes.push(loudnessNote(s.loudness));
    if (s.dolbyVision !== undefined) changes.push(dolbyVisionNote(s.dolbyVision));
    const to = moved.get(s.sourceIndex);
    if (to !== undefined) changes.push(`moved to output #${to}`);
    if (isMkvCover(model, s) && probe.container !== 'mkv') {
      changes.push(`written as attachment cover.${coverFile(s.codec).ext}`);
    }
    changes.push(...metadataChanges(s, p));
    if (changes.length > 0) lines.push(`${p.type} #${p.index}: ${changes.join(', ')}`);
  }
  lines.push(...sidecarLines(model), ...sidecarOutputLines(model));
  return lines;
}

/**
 * One line per stream from an extra input, in input order: `add subtitle from <file> (<language|und>[,
 * forced][, sdh][, convert <from>→<to>])`, or `drop subtitle from <file>` (with `(container can't
 * hold it)` when the container is why).
 */
function sidecarLines(model: BuildModel): string[] {
  const extras = model.streams
    .filter(isExtraStream)
    .sort((a, b) => (a.input ?? 0) - (b.input ?? 0) || a.order - b.order);
  return extras.flatMap((s) => {
    const input = extraInputOf(model, s);
    if (!input) return [];
    const { file, language, forced, sdh } = input.label;
    if (!s.keep) {
      const why = containerCanHold(model.container, { type: s.type, codec: input.codec })
        ? ''
        : " (container can't hold it)";
      return [`drop ${s.type} from ${file}${why}`];
    }
    const notes = [lang(language)];
    if (forced) notes.push('forced');
    if (sdh) notes.push('sdh');
    if (s.mode === 'convert') {
      notes.push(`convert ${input.codec}→${s.codec}`);
    }
    return [`add ${s.type} from ${file} (${notes.join(', ')})`];
  });
}

/**
 * Makes the kept streams' default flags what the output file will have, in place, so verify can
 * compare them strictly (final review I1). Per type, in output order: the first flagged default
 * stays and the rest are cleared; with no default audio, the first kept audio becomes default; an
 * mp4 with subtitles and no default subtitle gets its first kept subtitle flagged (the mp4 muxer
 * flags it anyway); the same for video in an mp4 (its first non-cover video). Matroska writes the flags as given (`default_mode` passthrough). Only for a
 * model that is written: the identity check comes first, so an unchanged file stays as it is.
 * Returns a plan note per changed stream.
 */
export function normalizeDefaults(model: BuildModel, probe?: ProbeResult): Map<StreamPlan, string> {
  // Pictures (isPicture, with the probe; flagged covers without it) never take the default flag.
  const picture = (s: StreamPlan) => {
    const src = isExtraStream(s)
      ? undefined
      : probe?.streams.find((p) => p.index === s.sourceIndex);
    return src && probe ? isPicture(src, probe.streams) : s.attachedPic;
  };
  const notes = new Map<StreamPlan, string>();
  // An mp4 muxer enables a video track that was told "not default", so verify would see a flag the
  // plan did not have: video is normalised like a subtitle there (covers are not video tracks).
  const types =
    model.container === 'mp4'
      ? (['video', 'audio', 'subtitle'] as const)
      : (['audio', 'subtitle'] as const);
  for (const type of types) {
    const streams = streamsOf(model, type).filter((s) => !picture(s));
    const first = streams.find((s) => s.default);
    for (const s of streams) {
      if (s.default && s !== first) {
        s.default = false;
        notes.set(s, `only one default ${type} track`);
      }
    }
    const lead = streams[0];
    if (first !== undefined || lead === undefined) continue;
    if (type === 'audio') {
      lead.default = true;
      notes.set(lead, 'no audio track was default');
    } else if (model.container === 'mp4') {
      lead.default = true;
      notes.set(lead, `mp4 cannot have no default ${type}`);
    }
  }
  return notes;
}

/** Hardware encoders that also need an hwaccel listed by `ffmpeg -hwaccels`. */
const NEEDS_HWACCEL: Record<string, string> = { hevc_nvenc: 'cuda', h264_nvenc: 'cuda' };

/**
 * What `auto` tries, best first. VA-API is not here: it stays opt-in (name `hevc_vaapi`,
 * `h264_vaapi` or `av1_vaapi`) until its render path has been checked on a real AMD GPU.
 */
const AUTO_ENCODERS: Record<'hevc' | 'h264' | 'av1', string[]> = {
  hevc: ['hevc_nvenc', 'hevc_qsv', 'libx265'],
  h264: ['h264_nvenc', 'h264_qsv', 'libx264'],
  av1: ['libsvtav1', 'libaom-av1'],
};

/** ffmpeg has the encoder and, for NVENC, the CUDA hwaccel it needs. */
export function encoderUsable(
  encoder: string,
  caps: { encoders: readonly string[]; hwaccels: readonly string[] },
): boolean {
  const hwaccel = NEEDS_HWACCEL[encoder];
  return (
    caps.encoders.includes(encoder) && (hwaccel === undefined || caps.hwaccels.includes(hwaccel))
  );
}

/**
 * `auto` → the first available encoder in preference order (hardware first); a named encoder →
 * itself when ffmpeg has it. Null when nothing fits.
 */
export function resolveEncoder(
  codec: 'hevc' | 'h264' | 'av1',
  encoder: string,
  caps: { encoders: string[]; hwaccels: string[] },
): string | null {
  if (encoder !== 'auto') return caps.encoders.includes(encoder) ? encoder : null;
  return AUTO_ENCODERS[codec].find((e) => encoderUsable(e, caps)) ?? null;
}

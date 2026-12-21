import type { DeviceProfileId, FinishPhase, JsonValue, ProbeSummary } from '@transcoda/shared';
import type { PluginContext } from './context.ts';

export interface FileStats {
  path: string;
  sizeBytes: number;
  mtime: string;
  nlink: number;
}

export interface ProbeResult extends ProbeSummary {
  formatName: string;
  chapters: number;
  raw: JsonValue;
}

/** Data-port values: a missing/unknown source resolves to 'unknown'. */
export type DataValue = JsonValue | 'unknown';

export interface HookContextBase {
  probe: ProbeResult;
  file: FileStats;
  /** By input port id. */
  data: Record<string, DataValue>;
  capabilities: { encoders: string[]; filters: string[]; hwaccels: string[] };
  log(message: string): void;
  /** Core nodes get `corePluginContext()`; plugin nodes get their own plugin's context. */
  plugin: PluginContext;
}

export interface DecideContext extends HookContextBase {
  /** The walk's clock (epoch ms), so a decide hook stays pure. */
  now: number;
}
export interface DecideResult {
  port: string;
  reason: string;
  findings?: Record<string, JsonValue>;
}

export interface BuildContext extends HookContextBase {
  model: BuildModel;
}
export interface BuildResult {
  model: BuildModel;
  reason: string;
  findings?: Record<string, JsonValue>;
}

export interface FinishContext extends HookContextBase {
  model: BuildModel;
}
export type FinishAction =
  /** Core's Render step: the encode happens here; `qualityCheck` makes a damaged source take Damaged. */
  | { kind: 'render'; qualityCheck: boolean }
  /**
   * Core's Size gate. `belowMinimum` (since 1.4.0; absent means `keep-original`) is what a result
   * that saves too little does: keep the original and take No, or write the plan's other changes
   * with the video kept as it is and take Yes.
   */
  | {
      kind: 'size-gate';
      minSavingPercent: number;
      belowMinimum?: 'keep-original' | 'write-track-changes' | undefined;
    }
  | { kind: 'replace'; recycleFolder: string | null }
  | { kind: 'move-copy'; mode: 'move' | 'copy'; outputRoot: string }
  | { kind: 'notify'; url: string; method: 'POST' | 'PUT' }
  /** What a plugin finish hook returns; `run` does the work after the write. */
  | { kind: 'plugin'; description: string; required: boolean };
export interface FinishResult {
  actions: FinishAction[];
  reason: string;
}

/** What the walker stores for a plugin action: the hook's action plus where it came from. */
export interface PluginFinishAction {
  kind: 'plugin';
  description: string;
  required: boolean;
  phase: FinishPhase;
  nodeType: string;
  nodeVersion: number;
  nodeId: string;
  workflowPath: string[];
  settings: Record<string, JsonValue>;
}
/** What the walker returns and the pipeline loops over. */
export type AnyFinishAction = FinishAction | PluginFinishAction;

/** The context of a plugin finish `run`, called after the write. */
export interface FinishRunContext extends HookContextBase {
  originalPath: string;
  newPath: string;
  replacedTo: 'recycle' | 'deleted' | null;
  beforeBytes: number;
  afterBytes: number;
  /**
   * `kept`: the step sits behind a size gate's `else`. The original was kept, `newPath` is
   * `originalPath`, `replacedTo` is null and `afterBytes` is the size of the discarded result.
   * Also after Replace original when the job's only change was writing subtitle files: they were
   * written next to the original, which was kept as it is (`afterBytes` is `beforeBytes`).
   * `damaged`: the step sits on a Damaged side (the source has decode errors or is cut off);
   * nothing was rendered or written. See `damage`.
   * `waiting` (since 1.5.0): the step sits behind Approval's Waiting; the result is parked until a
   * person approves or rejects it on the job page, and nothing was written. See `approval`.
   */
  outcome: 'replaced' | 'moved' | 'copied' | 'kept' | 'damaged' | 'waiting';
  containerChanged: boolean;
  problemsSoFar: string[];
  /**
   * Set (only) behind a size gate's `else`: how much the result saved and the gate's minimum
   * (both %). Core always sends `null` elsewhere; optional so existing test contexts still compile.
   */
  gate?: { savedPercent: number; minSavingPercent: number } | null | undefined;
  /**
   * Set (only) on a Damaged side: what is wrong with the source and, when known, the stream (e.g.
   * `audio 1 (dts)`). There `newPath` is `originalPath`, `afterBytes` is `beforeBytes`,
   * `replacedTo` is null and `containerChanged` is false. Core always sends `null` elsewhere.
   */
  damage?: { reason: string; stream?: string } | null | undefined;
  /**
   * Set (only) behind Approval's Waiting (since 1.5.0): when the parked result expires (ISO 8601,
   * UTC; with no answer by then it is rejected) and whether this run is the reminder a day before
   * that (`true`) or the notice when it was parked (`false`). There `newPath` is `originalPath`,
   * `replacedTo` is null, `afterBytes` is the parked result's size and `beforeBytes` the
   * original's; `jobUrl` opens the job page, where a person approves or rejects it. Core always
   * sends `null` elsewhere; optional so existing test contexts still compile.
   */
  approval?: { expiresAt: string; reminder: boolean } | null | undefined;
  /** The job's page in the UI (`TRANSCODA_PUBLIC_URL` + `/jobs/<id>`); null when no public URL is configured. */
  jobUrl: string | null;
  /** The job's workflow name, as the job page shows it. */
  workflowName: string;
}
/**
 * `output` (since 1.6.0) is for a finish node that declares two or more outputs: the id of the one
 * the file leaves by, so the steps wired to it run and the steps behind the others do not. Left
 * out, a step that answers `ok: true` takes its first output and one that fails takes none. A node
 * with one output or none ignores it.
 */
export type FinishRunResult =
  | { ok: true; message: string; output?: string | undefined }
  | { ok: false; message: string; retryable?: boolean | undefined; output?: string | undefined };

export interface DataContext extends HookContextBase {}
/**
 * A data node with one `data:*` output returns that port's value as `value`. With several
 * outputs `value` must be an object keyed by output id (`{ language, title, ids }`): each port
 * gets its own key; anything else makes every port `'unknown'`.
 */
export interface DataResult {
  value: DataValue;
  reason: string;
}

export const STREAM_PLAN_TYPES = ['video', 'audio', 'subtitle', 'attachment', 'data'] as const;

/**
 * `data` streams (mp4 tmcd timecode, mkv metadata tracks) are always kept in copy mode, never
 * converted, and are ignored by identity comparison, target checks and verify's per-stream match
 * (counted only).
 */
export interface StreamPlan {
  /**
   * The probe index of the source stream. A stream from an extra input has `sourceIndex = -input`
   * (never a probe index) and is read as stream 0 of that input.
   */
  sourceIndex: number;
  /**
   * 1-based index into `BuildModel.extraInputs` for a stream that comes from an extra input file;
   * absent or 0 means the source. Plugin build hooks may read it but never change it.
   */
  input?: number | undefined;
  type: (typeof STREAM_PLAN_TYPES)[number];
  keep: boolean;
  mode: 'copy' | 'convert';
  codec: string;
  encoder: string | null;
  quality: number | null;
  preset: string | null;
  /**
   * Audio: the target bitrate. Video: alone, a target bitrate; with `quality`, capped quality (the
   * encoder keeps the quality but never spends more than this bitrate).
   */
  bitrateKbps: number | null;
  channels: number | null;
  profile: string | null;
  pixelFormat: string | null;
  language: string | null;
  title: string | null;
  default: boolean;
  forced: boolean;
  /** Cover art (`attached_pic`); exempt from target checks, never encoded. */
  attachedPic: boolean;
  /** Other ffprobe disposition flags carried through verbatim (comment, hearing_impaired, …). */
  dispositions: string[];
  order: number;
  /**
   * Why a node dropped the stream, when its language alone does not say (`same as audio #1 (AAC
   * 2.0 English)`): the plan's note for the dropped stream. Read only while `keep` is false.
   */
  dropReason?: string | undefined;
  /**
   * Picture changes for a video stream in convert mode (since 1.6.0); ignored in copy mode. See
   * {@link VideoFilters}. Absent: the picture is encoded as the source has it.
   */
  videoFilters?: VideoFilters | undefined;
  /**
   * A converted audio stream normalized to this loudness (EBU R128, ffmpeg's `loudnorm`; since
   * 1.6.0): the engine measures the source track in a first pass and normalizes with the measured
   * values in the encode. Set by core's Encode audio only: a plugin build hook may read it, or drop
   * the stream, but the walk fails a hook that adds or changes it.
   */
  loudness?: LoudnessTarget | undefined;
  /**
   * A converted video stream encoded at the quality that reaches this VMAF score (0–100; since
   * 1.9.0). The engine searches for that quality before the encode: it encodes short samples of
   * the source with the stream's encoder at a few qualities and scores each against the source.
   * `quality` stays null until then (a plan shows "decided while encoding"); a `bitrateKbps`
   * alongside it is the ceiling, as with a fixed quality. Set by core's Encode video; a build hook
   * may read, change or clear it.
   */
  targetVmaf?: number | undefined;
  /**
   * A copied Dolby Vision video stream written as another profile (since 1.13.0): core's Convert
   * Dolby Vision. The engine converts the stream's metadata with dovi_tool before the encode and
   * writes the converted stream in place of the source's. Set by core only: a plugin build hook
   * may read it, or drop the stream, but the walk fails a hook that adds or changes it.
   */
  dolbyVision?: DolbyVisionConversion | undefined;
}

/**
 * A Dolby Vision profile conversion of a copied HEVC stream (since 1.13.0): from profile 7 (an
 * HDR10 base layer with an enhancement layer) to profile 8.1 (the base layer with the metadata
 * only). The enhancement layer is dropped: a minimal one (`mel`) carries nothing a player shows,
 * a full one (`fel`) carries picture detail that is lost.
 */
export interface DolbyVisionConversion {
  from: 7;
  to: '8.1';
  enhancementLayer: 'mel' | 'fel';
}

/**
 * Picture changes a video encode applies before the encoder, in this order: deinterlace, crop,
 * denoise, scale (since 1.6.0; denoise and upscaler since 1.14.0). Sizes are whole pixels in the
 * picture as it is shown (after ffmpeg turns a rotated source upright), and even: 4:2:0 video has
 * one color sample per 2×2 pixels. The render refuses anything else.
 */
export interface VideoFilters {
  /** Deinterlace every frame (bwdif on the CPU, the GPU's own deinterlacer on Intel QSV). */
  deinterlace?: boolean | undefined;
  /** The part of the picture kept: its size and its top-left corner. */
  crop?: { width: number; height: number; x: number; y: number } | undefined;
  /**
   * Denoise after the crop and before the scale (since 1.14.0): ffmpeg's `hqdn3d` at a light or
   * medium strength. It runs on the CPU, whatever the encoder.
   */
  denoise?: VideoDenoise | undefined;
  /** The output size, after the crop. */
  scale?: { width: number; height: number } | undefined;
  /**
   * How `scale` enlarges the picture (since 1.14.0): `lanczos` on the CPU, or a shader run by
   * libplacebo on a Vulkan GPU: `fsrcnnx` (sharp, for live action) or `anime4k` (for animation).
   * The shader files are the server's; a server without a usable Vulkan device refuses the shader
   * methods. Needs `scale`. The output has square pixels, so `scale` is the shape a player shows
   * (an anamorphic DVD's 720x480 at 4:3 upscales to 1440x1080). Absent: ffmpeg's default scaler,
   * keeping the pixel shape.
   */
  upscaler?: VideoUpscaler | undefined;
}

/** {@link VideoFilters.denoise}'s strengths (since 1.14.0). */
export type VideoDenoise = 'light' | 'medium';

/** {@link VideoFilters.upscaler}'s methods (since 1.14.0). */
export type VideoUpscaler = 'lanczos' | 'fsrcnnx' | 'anime4k';

/**
 * Loudness normalization targets (since 1.6.0): integrated loudness (LUFS), true peak (dBTP),
 * loudness range (LU).
 */
export interface LoudnessTarget {
  integrated: number;
  truePeak: number;
  range: number;
}

/** A file read next to the source: a subtitle sidecar. Streams from it carry `StreamPlan.input`. */
export interface ExtraInput {
  /** Absolute realpath of a file beside the source (a subtitle sidecar). */
  path: string;
  kind: 'subtitle';
  /** After a successful replace: leave the file, or move it to the recycle folder. */
  afterReplace: 'keep' | 'recycle';
  /**
   * The file's own subtitle codec: picks the ffmpeg demuxer (`-f`) and lets the diff say
   * `convert subrip→mov_text` after `fitToContainer` rewrites the stream's codec.
   */
  codec: string;
  /** For plan/diff text: language (639-2/T or null), forced, sdh, the file's base name. */
  label: { file: string; language: string | null; forced: boolean; sdh: boolean };
}

/**
 * A subtitle track of the source written to a file next to the video (since 1.6.0): core's
 * Extract subtitles to files. The engine extracts it from the source and the write step (Replace
 * original, Move or copy) puts it next to the file it writes, under `file`.
 */
export interface SidecarOutput {
  /** The probe index of the source's subtitle stream. */
  sourceIndex: number;
  /**
   * The file's name (no folder): the video's name without its extension, then the language and
   * flags, then the format's extension (`Example Show S01E03.en.forced.srt`).
   */
  file: string;
  /** What ffmpeg writes: the track as it is (`copy`), or converted to SubRip or ASS. */
  codec: 'copy' | 'srt' | 'ass';
  /** ffmpeg's muxer for the file. */
  format: 'srt' | 'ass' | 'webvtt' | 'sup';
  /**
   * A file of that name already there when the write step runs: keep it, or replace it (the old
   * file goes to the recycle folder). Move or copy never replaces a file.
   */
  ifExists: 'keep' | 'replace';
  /** For plan text: language (639-2/T or null), forced, sdh, and the source track's codec. */
  label: { language: string | null; forced: boolean; sdh: boolean; codec: string };
}

export interface BuildModel {
  container: 'mkv' | 'mp4';
  streams: StreamPlan[];
  /**
   * Extra input files, in input order (`-i` 1, 2, …). Only core nodes may add or change them: the
   * walker fails a plugin build hook that does.
   */
  extraInputs?: ExtraInput[] | undefined;
  /**
   * Subtitle files to write next to the video (since 1.6.0). Only core nodes may add or change
   * them: the walker fails a plugin build hook that does.
   */
  sidecarOutputs?: SidecarOutput[] | undefined;
  targets: DeviceProfileId[];
  inputArgs: string[];
  globalArgs: string[];
}

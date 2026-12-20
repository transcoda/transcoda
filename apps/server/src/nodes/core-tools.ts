// What the engine lends a core node: the tools on `ctx.core` and the shapes of their answers.
// Declared here, where the nodes use them; the engine implements them (engine/pipeline-prepare.ts).
import type { JsonValue, ScriptEntry, ScriptFacts, ScriptRunResult } from '@transcoda/shared';
import type { CropDetectResult } from '../engine/media/crop-detect.ts';
import type { DolbyVisionLayerResult } from '../engine/media/dolby-vision-layer.ts';

export type { CropDetectResult } from '../engine/media/crop-detect.ts';
export type { DolbyVisionLayerResult } from '../engine/media/dolby-vision-layer.ts';

/**
 * What Check source's pass found. `damaged`: a source decoder reported an error the source
 * reproduces, or the file is cut off (`CUT_OFF_SECONDS` in engine/check-source.ts); `stream` names
 * the stream when the error says which. `error`: the pass could not tell (a read error on a disk or network share, a timeout, a
 * demuxer error without a decoder error, ffmpeg failed without a source error, ffmpeg stopped by
 * the memory guard): never damage. `final`: another try would end the same way (the memory guard
 * stopped ffmpeg), so the job is not retried.
 */
export type CheckSourceResult =
  | { kind: 'ok'; warnings: string[] }
  | { kind: 'damaged'; reason: string; stream?: string }
  | { kind: 'error'; message: string; final?: true };

/** What Already processed asks: a workflow (null: the job's own) and a version (null: any). */
export interface AlreadyProcessedQuery {
  workflowId: string | null;
  version: number | null;
}

export interface AlreadyProcessedAnswer {
  processed: boolean;
  reason: string;
  findings: Record<string, JsonValue>;
}

/** What the Script node hands the sandbox: its code, the facts and its parameters' values. */
export interface ScriptRunInput {
  script: string;
  /** The function to call: `decide`, or `compute` for a script that declares only values. */
  entry: ScriptEntry;
  facts: ScriptFacts;
  params: Record<string, JsonValue>;
}

/** Runs Script node code in the sandbox (script-host/script-host.ts); never throws. */
export interface ScriptRunner {
  run(input: ScriptRunInput): Promise<ScriptRunResult>;
}

/**
 * Engine tools a core node may use from its hook context (`ctx.core`, server-side only: never sent
 * to a plugin). The pipeline binds them to the job's file, probe and cancel signal.
 */
export interface CoreTools {
  checkSource(opts: { decodeVideo: boolean }): Promise<CheckSourceResult>;
  /**
   * Already processed: the job's history by fingerprint, then by content hash
   * (engine/already-processed.ts).
   */
  alreadyProcessed(q: AlreadyProcessedQuery): Promise<AlreadyProcessedAnswer>;
  /**
   * Encode video's "Crop black bars: auto": cropdetect on samples of the video stream with this
   * probe index (engine/media/crop-detect.ts). A dry run runs it too, so its plan names the crop.
   */
  detectCrop(streamIndex: number): Promise<CropDetectResult>;
  /**
   * Convert Dolby Vision: whether the profile 7 stream with this probe index has a minimal or a
   * full enhancement layer, from dovi_tool's reading of a few samples
   * (engine/media/dolby-vision-layer.ts). A dry run reads them too, so its plan says which. Absent
   * where the file is not read (an estimate): the node then converts nothing.
   */
  detectDolbyVisionLayer?(streamIndex: number): Promise<DolbyVisionLayerResult>;
  /**
   * The Script node's run in the sandbox (docs/dev/scripts.md); absent where scripts cannot run
   * (an estimate without a script host): the node then takes its error output.
   */
  runScript?: ScriptRunner['run'];
  /** The library the job's file is in, for the Script node's facts; null when none. */
  library?: { id: string; name: string } | null;
}

// What a workflow would do to one file, decided as a dry run decides it but from the stored
// probe: no encode, no write, no probe, nothing read from disk. The few steps that would read
// the file or its folder are answered without reading them (estimateTools, estimateRegistry).
import type { AnyNodeDefinition, ProbeResult } from '@transcoda/sdk';
import type { WorkflowGraph } from '@transcoda/shared';
import type { Database } from '../../db/open.ts';
import { findPriorRun } from '../../db/repos/jobs/jobs.ts';
import type { SavingsFileRow } from '../../db/repos/library-savings.ts';
import { resolutionClass } from '../../db/repos/library-stats.ts';
import { createEmbedSidecarSubtitles } from '../../nodes/core/embed-subtitles.ts';
import { createExtractSubtitles } from '../../nodes/core/extract-subtitles.ts';
import type { CoreTools, ScriptRunner } from '../../nodes/core-tools.ts';
import { NodeRegistry, type RegisteredNode } from '../../nodes/registry.ts';
import { copyPictures, isIdentity, kept, streamCodecArgs } from '../model/model.ts';
import { laneFor, pictureOf, sizeGateDecides } from '../pipeline/pipeline.ts';
import { alreadyProcessed, type WalkDeps, walkBuild, walkDecide } from '../walk/walk.ts';
import type { SourceClass } from './ratios.ts';
import { type EncodeSignature, signatureOf } from './signature.ts';

/** Where a file lands in the estimate. */
export type FileOutcome =
  /** No stored probe of what is there now. */
  | { kind: 'unread' }
  /** A real run of the workflow already ended on this file: it would not run again. */
  | { kind: 'already-processed' }
  /** The walk could not decide: a plugin step, or a step that failed. */
  | { kind: 'unknown'; reason: string }
  /** Nothing to do, or the path never replaces the file (it keeps it, or writes elsewhere). */
  | { kind: 'no-replace' }
  /** It would replace the file without encoding video: a remux, track changes. */
  | { kind: 'tracks-only' }
  /** It would encode the video and replace the file. */
  | {
      kind: 'encode';
      source: SourceClass;
      signature: EncodeSignature;
      /** The strictest size gate before the replace; null without one. */
      minSavingPercent: number | null;
    };

/** Why a plugin's deciding or planning step is not run for an estimate. */
export const PLUGIN_STEP_TEXT = 'plugin steps are not run for an estimate';

/** Embed subtitles that finds no subtitle files: looking would read every file's folder. */
const NO_SIDECARS = createEmbedSidecarSubtitles({ find: async () => ({ found: [], skipped: [] }) });

/** Extract subtitles that finds no file in the way: looking would read every file's folder. */
const NOTHING_THERE = createExtractSubtitles(async () => false);

/** Core nodes that would read the disk, answered without it. */
const OFFLINE: ReadonlyMap<string, AnyNodeDefinition> = new Map<string, AnyNodeDefinition>([
  [NO_SIDECARS.type, NO_SIDECARS as AnyNodeDefinition],
  [NOTHING_THERE.type, NOTHING_THERE as AnyNodeDefinition],
]);

/**
 * The registry an estimate walks with. A plugin's condition, data and action steps cannot be
 * run (they may ask a service once per file, tens of thousands of times), so they make the walk
 * fail and the file count as "could not tell". A plugin's finish step only sends or refreshes
 * something after the write: it is stubbed to do nothing, since it changes no size. Embed
 * subtitles finds no subtitle files, so nothing is read from disk (a subtitle adds little).
 */
export function estimateRegistry(registry: NodeRegistry): NodeRegistry {
  return new NodeRegistry(
    registry.list().map((entry): RegisteredNode => {
      if (entry.source.kind === 'core') {
        const def = OFFLINE.get(entry.def.type);
        return def === undefined ? entry : { ...entry, def };
      }
      if (entry.def.kind === 'finish') {
        const def = {
          ...entry.def,
          finish: async () => ({ actions: [], reason: 'not run for an estimate' }),
        } as AnyNodeDefinition;
        return { def, source: entry.source };
      }
      return { ...entry, unavailable: () => PLUGIN_STEP_TEXT };
    }),
  );
}

/**
 * The engine tools for a core node, answered without reading the file: Check source finds it
 * sound (its pass decodes the whole file), crop detection finds no black bars (it samples the
 * video), and Already processed looks the file up by fingerprint only (no content hash).
 */
export function estimateTools(
  db: Database,
  workflowId: string,
  version: number,
  fp: string,
  scripts?: ScriptRunner,
): CoreTools {
  return {
    // The estimate runs scripts too: the file's path decides as it would in a real run.
    library: null,
    ...(scripts ? { runScript: (input) => scripts.run(input) } : {}),
    checkSource: async () => ({ kind: 'ok', warnings: [] }),
    detectCrop: async () => ({ kind: 'none' }),
    alreadyProcessed: (q) =>
      alreadyProcessed(
        {
          db,
          jobId: '',
          jobWorkflowId: workflowId,
          jobWorkflowVersion: version,
          fingerprint: fp,
          contentHash: async () => null,
        },
        q,
      ),
  };
}

export interface EstimateWalk {
  db: Database;
  graph: WorkflowGraph;
  workflowId: string;
  version: number;
  /** Runs Script node code (absent: Script nodes take their error output). */
  scripts?: ScriptRunner;
  /** The walk's deps without `core` (bound per file). */
  deps: Omit<WalkDeps, 'core'>;
}

/** A stored probe as the walk takes it; null when it is missing or not a probe. */
function probeOf(text: string | null): ProbeResult | null {
  if (text === null) return null;
  try {
    const p = JSON.parse(text) as Partial<ProbeResult> | null;
    if (!p || typeof p !== 'object' || !Array.isArray(p.streams)) return null;
    // An output probe is stored without ffprobe's raw output, which no step reads.
    return { ...p, raw: p.raw ?? null } as ProbeResult;
  } catch {
    return null;
  }
}

/** What the workflow would do to `file`. */
export async function fileOutcome(w: EstimateWalk, file: SavingsFileRow): Promise<FileOutcome> {
  const probe = probeOf(file.probe);
  if (!probe) return { kind: 'unread' };
  if (findPriorRun(w.db, file.fingerprint, w.workflowId, w.version, { processedOnly: true })) {
    return { kind: 'already-processed' };
  }
  const deps: WalkDeps = {
    ...w.deps,
    core: estimateTools(w.db, w.workflowId, w.version, file.fingerprint, w.scripts),
  };
  const input = {
    graph: w.graph,
    probe,
    file: {
      path: file.path,
      sizeBytes: file.sizeBytes,
      mtime: new Date(file.mtimeMs).toISOString(),
      nlink: 1,
    },
    attempt: 1,
    dryRun: true,
  };
  const decided = await walkDecide(deps, input);
  if (decided.kind === 'failed') return { kind: 'unknown', reason: decided.reason };
  const built = await walkBuild(deps, input, decided);
  if (built.kind === 'failed') return { kind: 'unknown', reason: built.reason };
  const { model, actions } = built;
  copyPictures(model, probe);
  if (isIdentity(model, probe)) return { kind: 'no-replace' };
  if (!actions.some((a) => a.kind === 'replace')) return { kind: 'no-replace' };
  if (laneFor(model, probe) === 'quick') return { kind: 'tracks-only' };
  const video = kept(model).find(
    (s) => s.type === 'video' && s.mode === 'convert' && !pictureOf(s, probe),
  );
  const signature = video ? signatureOf(streamCodecArgs(video, 0)) : null;
  const src = probe.streams.find((s) => s.index === video?.sourceIndex);
  if (!video || !signature || !src) return { kind: 'tracks-only' };
  return {
    kind: 'encode',
    source: { codec: src.codec, resolution: resolutionClass(src.width, src.height) },
    signature,
    minSavingPercent: sizeGateDecides(actions)?.minSavingPercent ?? null,
  };
}

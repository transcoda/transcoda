// A result parked by an Approval step across a restart (docs/dev/engine.md, "Approval"): what
// the job had in memory when it parked is kept with its `job_approvals` row, and the job is picked
// up from it after a restart, still waiting, without probing, walking or encoding again.
import { join } from 'node:path';
import type { BuildModel, ProbeResult } from '@transcoda/sdk';
import type { JobPlan, JsonValue, NodeProblem } from '@transcoda/shared';
import { z } from 'zod';
import type { Fingerprint } from '../../db/repos/files.ts';
import { findApprovalResume, type JobRow } from '../../db/repos/jobs/jobs.ts';
import type { LibraryRow } from '../../db/repos/libraries.ts';
import type { EngineFinishAction } from '../../nodes/core/approval.ts';
import { resolveArgs } from '../model/model.ts';
import type { GateBranch } from '../walk/walk.ts';
import type { PipelineCore } from './core.ts';
import { type PlanNotes, replanFor } from './plan.ts';
import { logPathFor, type Prepared, stepOf } from './types.ts';

/** The snapshot's shape; a row with another version is not picked up again. */
const PARKED_VERSION = 1;

/** What a job parked at an Approval step needs to go on after a restart. */
export interface ParkedJob {
  version: typeof PARKED_VERSION;
  /** The Approval's action in `actions`: the finish steps go on from there. */
  actionIndex: number;
  realPath: string;
  /** The library as prepare resolved it (root and recycle folder as realpaths). */
  library: LibraryRow;
  fp: Fingerprint;
  probe: ProbeResult;
  model: BuildModel;
  asBuilt: BuildModel;
  autoStreams: number[];
  actions: EngineFinishAction[];
  gates: GateBranch[];
  renderNodeId: string | null;
  writes: boolean;
  plan: JobPlan;
  planNotes: PlanNotes;
  /** The parked output, inside the job's temp dir. */
  outputPath: string;
  coverFiles: [number, string][];
  extraInputFiles: [number, string][];
  args: string[];
  command: string;
  estimatedBytes: number | null;
  warnings: string[];
  outputProbe: ProbeResult | null;
  trackChanges: { reason: string } | null;
  sourceHash: string | null;
  nodeProblems: NodeProblem[];
}

const obj = z.record(z.string(), z.unknown());
const pairs = z.array(z.tuple([z.number().int(), z.string()]));
/** Checks the shape a corrupt or foreign cell would break; the parts are the engine's own data. */
const ParkedSchema = z.object({
  version: z.literal(PARKED_VERSION),
  actionIndex: z.number().int().min(0),
  realPath: z.string().min(1),
  library: z.object({ id: z.string(), path: z.string() }).loose(),
  fp: z.object({
    sizeBytes: z.number(),
    mtimeMs: z.number(),
    ino: z.number(),
    dev: z.number(),
    nlink: z.number(),
  }),
  probe: obj,
  model: z.object({ streams: z.array(obj) }).loose(),
  asBuilt: z.object({ streams: z.array(obj) }).loose(),
  autoStreams: z.array(z.number().int()),
  actions: z.array(z.object({ kind: z.string() }).loose()),
  gates: z.array(obj),
  renderNodeId: z.string().nullable(),
  writes: z.boolean(),
  plan: obj,
  planNotes: z.object({
    originalLanguage: z.string().nullable(),
    notes: z.array(z.string().nullable()),
  }),
  outputPath: z.string().min(1),
  coverFiles: pairs,
  extraInputFiles: pairs,
  args: z.array(z.string()),
  command: z.string(),
  estimatedBytes: z.number().nullable(),
  warnings: z.array(z.string()),
  outputProbe: obj.nullable(),
  trackChanges: z.object({ reason: z.string() }).nullable(),
  sourceHash: z.string().nullable(),
  nodeProblems: z.array(obj),
});

/** The snapshot of a job about to park at `actions[actionIndex]`, as stored with its row. */
export function parkedJobOf(
  core: PipelineCore,
  job: JobRow,
  p: Prepared,
  actionIndex: number,
): JsonValue {
  const parked: ParkedJob = {
    version: PARKED_VERSION,
    actionIndex,
    realPath: p.realPath,
    library: p.library,
    fp: p.fp,
    probe: p.probe,
    model: p.model,
    asBuilt: p.asBuilt,
    autoStreams: [...p.autoStreams],
    actions: p.actions,
    gates: p.gates,
    renderNodeId: p.renderNodeId,
    writes: p.writes,
    plan: p.plan,
    planNotes: p.planNotes,
    outputPath: p.outputPath,
    coverFiles: [...p.coverFiles],
    extraInputFiles: [...p.extraInputFiles],
    // Kept with its files resolved: a parked job is past its encode and never runs it again.
    args: resolveArgs(p.args, p.files),
    command: p.command,
    estimatedBytes: p.estimatedBytes,
    warnings: p.warnings,
    outputProbe: p.outputProbe,
    trackChanges: p.trackChanges,
    sourceHash: core.sourceHashes.get(job.id) ?? null,
    nodeProblems: core.nodeProblems.get(job.id) ?? [],
  };
  // Plain data all through: the round trip through JSON is what the row keeps.
  return JSON.parse(JSON.stringify(parked)) as JsonValue;
}

/**
 * The job's snapshot from its row; a reason instead when there is none (parked by an older
 * version), it cannot be read, or it does not fit the job (its output outside the job's temp dir,
 * or no Approval where it parked).
 */
export function readParkedJob(
  core: PipelineCore,
  job: JobRow,
): { ok: true; parked: ParkedJob } | { ok: false; reason: string } {
  const raw = findApprovalResume(core.deps.db, job.id);
  if (raw === null) return { ok: false, reason: 'nothing was kept to pick it up again' };
  const parsed = ParkedSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, reason: 'what was kept of it cannot be read' };
  const parked = parsed.data as unknown as ParkedJob;
  const tempDir = join(core.deps.config.transcodeDir, job.id);
  if (!parked.outputPath.startsWith(`${tempDir}/`)) {
    return { ok: false, reason: 'what was kept of it names another folder' };
  }
  if (parked.actions[parked.actionIndex]?.kind !== 'approval') {
    return { ok: false, reason: 'what was kept of it names no Approval step' };
  }
  return { ok: true, parked };
}

/**
 * The job as it was in memory when it parked, from its snapshot: verified (`outputProbe`), at its
 * Approval step, nothing written. Its walk is the row's (the Waiting branch may have moved it
 * since the snapshot). The per-job maps get the source's hash and the node problems back.
 */
export function preparedFromParked(core: PipelineCore, job: JobRow, parked: ParkedJob): Prepared {
  const { config } = core.deps;
  const approval = parked.actions[parked.actionIndex];
  if (parked.sourceHash !== null) core.sourceHashes.set(job.id, parked.sourceHash);
  if (parked.nodeProblems.length > 0) core.nodeProblems.set(job.id, [...parked.nodeProblems]);
  return {
    realPath: parked.realPath,
    library: parked.library,
    fp: parked.fp,
    probe: parked.probe,
    model: parked.model,
    asBuilt: parked.asBuilt,
    autoStreams: new Set(parked.autoStreams),
    fit: 'software',
    actions: parked.actions,
    gates: parked.gates,
    damaged: null,
    renderNodeId: parked.renderNodeId,
    writes: parked.writes,
    // From the plan it parked with: one parked before that flag holds an encoded output.
    sidecarsOnly: parked.plan.sidecarsOnly === true,
    walkPath: (job.walkPath ?? []).map(stepOf),
    plan: parked.plan,
    planNotes: parked.planNotes,
    replan: replanFor(parked.probe, parked.planNotes),
    tempDir: join(config.transcodeDir, job.id),
    outputPath: parked.outputPath,
    logPath: logPathFor(config, job),
    coverFiles: new Map(parked.coverFiles),
    extraInputFiles: new Map(parked.extraInputFiles),
    lastBuildNode: null,
    runningNode:
      approval?.kind === 'approval'
        ? { nodeId: approval.nodeId, workflowPath: approval.workflowPath }
        : null,
    args: parked.args,
    // The args were kept resolved, so they name no placeholder.
    files: { inputs: [], output: parked.outputPath },
    command: parked.command,
    slot: null,
    estimatedBytes: parked.estimatedBytes,
    warnings: [...parked.warnings],
    outputProbe: parked.outputProbe,
    trackChanges: parked.trackChanges,
    written: null,
  };
}

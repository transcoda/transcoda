// The finish-phase entries the pipeline adds to a job's trace after the walk: a size gate's
// branch, a Render's Damaged, a plugin step's own answer, and the node a stop or failure cut.
import { RENDER_DAMAGED_PORT, TRACE_NOT_RUN, type TraceEntry } from '@transcoda/shared';
import { appendTrace, type JobRow, nextTraceSeq } from '../../db/repos/jobs/jobs.ts';
import { APPROVAL_WAITING_PORT } from '../../nodes/availability.ts';
import type { ApprovalAction, EngineFinishAction } from '../../nodes/core/approval.ts';
import type { QualityGateAction } from '../../nodes/core/quality-gate.ts';
import type { JobControl } from '../queue/scheduler.ts';
import { actionNode, type DamagedBranch, type GateBranch } from '../walk/walk.ts';
import type { PipelineCore } from './core.ts';
import { type Prepared, stepOf } from './types.ts';

/** The longest reason a finish entry added after the walk keeps (a plugin's answer is shown as is). */
const MAX_TRACE_REASON = 2000;

/**
 * The job ended (failed, canceled) while `p.runningNode` was at work: its trace says so with
 * `reason` (`failed: …`, `canceled: …`), so that node reads failed or canceled instead of done,
 * and the steps after it did not run.
 */
export function traceStopped(
  core: PipelineCore,
  job: JobRow,
  ctl: JobControl,
  p: Prepared,
  reason: string,
): void {
  const at = p.runningNode;
  if (at === null) return;
  p.runningNode = null;
  traceFinish(core, job, ctl, { ...at, source: 'core', port: null, reason });
}

/** Adds a size-gate entry to the job's trace (the branch it took, or that it depends). */
export function traceGate(
  core: PipelineCore,
  job: JobRow,
  ctl: JobControl,
  nodeId: string,
  o: { port: 'pass' | 'else' | null; reason: string; findings: GateFindings },
): void {
  traceFinish(core, job, ctl, { nodeId, workflowPath: [], source: 'core', ...o });
}

/** Traces a gate that passed on the measured size. */
export function traceGatePass(
  core: PipelineCore,
  job: JobRow,
  ctl: JobControl,
  gate: GateBranch,
  saving: number,
  minSavingPercent: number,
): void {
  traceGate(core, job, ctl, gate.nodeId, {
    port: 'pass',
    reason: `Size gate: saved ${saving.toFixed(1)}%, at least ${minSavingPercent}% \u2192 yes`,
    findings: gateFindings(minSavingPercent, saving),
  });
}

/**
 * Traces a gate whose result saved too little and that writes the track changes instead (or, in
 * a test encode, would): it continues on Yes.
 */
export function traceTrackChanges(
  core: PipelineCore,
  job: JobRow,
  ctl: JobControl,
  gate: GateBranch,
  g: { saving: number; minSavingPercent: number },
): void {
  const what = job.dryRun ? 'would write' : 'wrote';
  traceGate(core, job, ctl, gate.nodeId, {
    port: 'pass',
    reason: `Size gate: saved ${g.saving.toFixed(1)}%, below ${g.minSavingPercent}% \u2192 ${what} track changes without re-encoding \u2192 yes`,
    findings: { ...gateFindings(g.minSavingPercent, g.saving), trackChanges: true },
  });
}

/** Traces a gate after an earlier gate's track changes: nothing was encoded to measure. */
export function traceGateAfterTrackChanges(
  core: PipelineCore,
  job: JobRow,
  ctl: JobControl,
  gate: GateBranch,
  minSavingPercent: number,
): void {
  traceGate(core, job, ctl, gate.nodeId, {
    port: 'pass',
    reason: 'Size gate: only the track changes are written, nothing to measure \u2192 yes',
    findings: { ...gateFindings(minSavingPercent), trackChanges: true },
  });
}

/**
 * Traces a gate on a job whose only change is writing subtitle files: the video is not encoded,
 * so there is nothing to measure and it goes on to Yes (the files are written, the video kept).
 */
export function traceGateSidecarsOnly(
  core: PipelineCore,
  job: JobRow,
  ctl: JobControl,
  nodeId: string,
  minSavingPercent: number,
): void {
  traceGate(core, job, ctl, nodeId, {
    port: 'pass',
    reason:
      'Size gate: the video is not encoded, only subtitle files are written, nothing to measure \u2192 yes',
    findings: { ...gateFindings(minSavingPercent), sidecarsOnly: true },
  });
}

/**
 * Adds a finish-phase entry to the job's trace after the walk: a size gate's branch, or a
 * plugin finish step's own answer (after the walk's planned entry for that node).
 */
export function traceFinish(
  core: PipelineCore,
  job: JobRow,
  ctl: JobControl,
  o: {
    nodeId: string;
    workflowPath: string[];
    source: 'core' | 'plugin';
    port: string | null;
    reason: string;
    /** Only a gate's numbers: a finish step's findings may carry secrets. */
    findings?: GateFindings | QualityFindings;
    startedAt?: string;
  },
): void {
  if (ctl.stopReason() === 'shutdown') return;
  const now = core.deps.now().toISOString();
  const entry: TraceEntry = {
    seq: nextTraceSeq(core.deps.db, job.id),
    attempt: job.attempt,
    nodeId: o.nodeId,
    workflowPath: [...o.workflowPath],
    phase: 'finish',
    source: o.source,
    port: o.port,
    reason:
      o.reason.length > MAX_TRACE_REASON ? `${o.reason.slice(0, MAX_TRACE_REASON - 1)}…` : o.reason,
    findings: o.findings ?? {},
    startedAt: o.startedAt ?? now,
    endedAt: now,
  };
  appendTrace(core.deps.db, job.id, entry);
  core.events().publish({ type: 'job.trace', jobId: job.id, entry });
}

/**
 * The source is damaged and Render's Damaged is wired: records the branch on the trace and
 * moves the job's walk onto it (Done's steps were never taken). Runs nothing.
 */
export function recordDamagedBranch(
  core: PipelineCore,
  job: JobRow,
  ctl: JobControl,
  p: Prepared,
  branch: DamagedBranch,
  damage: { reason: string },
): void {
  traceFinish(core, job, ctl, {
    nodeId: branch.nodeId,
    workflowPath: [],
    source: 'core',
    port: RENDER_DAMAGED_PORT,
    reason: `Render: source is damaged (${damage.reason}) \u2192 Damaged`,
  });
  const at = p.walkPath.findIndex((s) => s.workflowPath.length === 0 && s.nodeId === branch.nodeId);
  if (at >= 0) {
    core.update(job, ctl, {
      walkPath: [
        ...p.walkPath.slice(0, at),
        { workflowPath: [], nodeId: branch.nodeId, port: RENDER_DAMAGED_PORT },
        ...branch.path,
      ].map(stepOf),
    });
  }
}

/**
 * A gate failed: records the `else` branch on the trace and moves the job's walk onto it (the
 * pass steps after the gate were never taken). Runs nothing.
 */
export function recordElseBranch(
  core: PipelineCore,
  job: JobRow,
  ctl: JobControl,
  p: Prepared,
  gate: GateBranch | undefined,
  /** `note`: why a gate that writes track changes kept the original after all. */
  g: { saving: number; minSavingPercent: number; note?: string },
): void {
  if (!gate) return;
  traceGate(core, job, ctl, gate.nodeId, {
    port: 'else',
    reason: `Size gate: saved ${g.saving.toFixed(1)}%, below ${g.minSavingPercent}% \u2192 no${g.note ? ` (${g.note})` : ''}`,
    findings: gateFindings(g.minSavingPercent, g.saving),
  });
  moveWalkToElse(core, job, ctl, p, gate);
}

/**
 * An Approval was rejected or expired: records Rejected (`else`) on the trace with `why`, and
 * moves the job's walk onto the steps behind it. Runs nothing.
 */
export function recordRejectedBranch(
  core: PipelineCore,
  job: JobRow,
  ctl: JobControl,
  p: Prepared,
  gate: GateBranch | undefined,
  action: ApprovalAction,
  why: string,
): void {
  traceFinish(core, job, ctl, {
    nodeId: action.nodeId,
    workflowPath: action.workflowPath,
    source: 'core',
    port: 'else',
    reason: `Approval: ${why}`,
  });
  if (gate) moveWalkToElse(core, job, ctl, p, gate);
}

/**
 * The job's walk from `gate` on takes its `else` (the pass steps after it were never taken). An
 * Approval whose Waiting ran is on the walk twice (see recordWaitingBranch): the last one leaves.
 */
export function moveWalkToElse(
  core: PipelineCore,
  job: JobRow,
  ctl: JobControl,
  p: Prepared,
  gate: GateBranch,
): void {
  const at = p.walkPath.findLastIndex(
    (s) => s.workflowPath.length === 0 && s.nodeId === gate.nodeId,
  );
  if (at >= 0) {
    p.walkPath = [
      ...p.walkPath.slice(0, at),
      { workflowPath: [], nodeId: gate.nodeId, port: 'else' },
      ...gate.elsePath,
    ].map(stepOf);
    core.update(job, ctl, { walkPath: p.walkPath });
  }
}

/**
 * An Approval parked its result and runs the steps behind Waiting: the job's walk takes Waiting
 * to them and comes back to the Approval, which the file then leaves by Approved (or later
 * Rejected): `…, Approval (waiting), <Waiting steps>, Approval (pass), <Approved steps>`.
 */
export function recordWaitingBranch(
  core: PipelineCore,
  job: JobRow,
  ctl: JobControl,
  p: Prepared,
  gate: GateBranch,
): void {
  const at = p.walkPath.findIndex((s) => s.workflowPath.length === 0 && s.nodeId === gate.nodeId);
  if (at < 0 || gate.waitingPath.length === 0) return;
  p.walkPath = [
    ...p.walkPath.slice(0, at),
    { workflowPath: [], nodeId: gate.nodeId, port: APPROVAL_WAITING_PORT },
    ...gate.waitingPath,
    ...p.walkPath.slice(at),
  ].map(stepOf);
  core.update(job, ctl, { walkPath: p.walkPath });
}

/**
 * A stop came before these steps behind an Approval's Waiting: each gets a `not run:` entry. The
 * walk lists every Waiting step from before the first one runs (recordWaitingBranch), and a core
 * notify step writes no entry of its own when it sends, so without it the job page could not tell
 * a step that never started from one that ran. A shutdown writes nothing (see traceFinish).
 */
export function traceNotRun(
  core: PipelineCore,
  job: JobRow,
  ctl: JobControl,
  actions: readonly EngineFinishAction[],
): void {
  const why =
    ctl.stopReason() === 'cancel' ? 'the job was canceled first' : 'the job stopped first';
  for (const action of actions) {
    const at = actionNode(action);
    if (at === null) continue;
    traceFinish(core, job, ctl, {
      ...at,
      source: action.kind === 'plugin' ? 'plugin' : 'core',
      port: null,
      reason: `${TRACE_NOT_RUN} ${why}`,
    });
  }
}

/**
 * A size gate's decision entry's findings: the minimum saving and, once measured, the saving
 * (percent, one decimal), so screens need not read them out of the reason. `trackChanges`: the
 * gate went on with the track changes alone (the video kept as it is). `sidecarsOnly`: the job only
 * writes subtitle files, so nothing was encoded to measure.
 */
type GateFindings = {
  minSavingPercent: number;
  savedPercent?: number;
  trackChanges?: true;
  sidecarsOnly?: true;
};

export function gateFindings(minSavingPercent: number, saving?: number): GateFindings {
  return saving === undefined
    ? { minSavingPercent }
    : { minSavingPercent, savedPercent: Math.round(saving * 10) / 10 };
}

/**
 * A Quality gate's decision entry's findings: the minimum it was held to and, once scored, the
 * VMAF (one decimal), the model, how it measured and how long scoring took (seconds). `mode:
 * 'roundtrip'`: the result was larger than its source and was scored scaled back to it, against
 * the gate's minimum for an upscale. `nothingToMeasure`: the video was not encoded, so it goes on
 * to Yes unscored.
 */
export type QualityFindings = {
  minVmaf: number;
  measure: 'sampled' | 'full';
  vmaf?: number;
  vmafModel?: string;
  mode?: 'roundtrip';
  seconds?: number;
  nothingToMeasure?: true;
};

/**
 * Adds a Quality gate's decision to the job's trace; on `else` the job's walk moves onto the
 * steps behind No (the Yes steps after it were never taken).
 */
export function traceQualityGate(
  core: PipelineCore,
  job: JobRow,
  ctl: JobControl,
  p: Prepared,
  action: QualityGateAction,
  gate: GateBranch | undefined,
  o: { port: 'pass' | 'else'; reason: string; findings: QualityFindings },
): void {
  traceFinish(core, job, ctl, {
    nodeId: action.nodeId,
    workflowPath: action.workflowPath,
    source: 'core',
    ...o,
  });
  if (o.port === 'else' && gate) moveWalkToElse(core, job, ctl, p, gate);
}

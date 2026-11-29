// The Approval step (docs/dev/engine.md, "Approval"): the rendered and verified output stays in
// the job's temp dir while a person decides on the job page. Nothing is written meanwhile and
// the job holds no lane. The wait lives in memory; the row keeps a snapshot of the job, so after
// a restart the job is picked up again, still waiting (approval-resume.ts). The original is never
// touched before an approval.
import { fmtBytes, type JsonValue } from '@transcoda/shared';
import {
  deleteApproval,
  insertApproval,
  type JobRow,
  parkedBytes,
  setApprovalResume,
} from '../../db/repos/jobs/jobs.ts';
import { APPROVAL_WAITING_PORT } from '../../nodes/availability.ts';
import type { ApprovalAction } from '../../nodes/core/approval.ts';
import { jobProbeOf } from '../media/probe.ts';
import type { JobControl } from '../queue/scheduler.ts';
import type { GateBranch } from '../walk/walk.ts';
import { parkedJobOf } from './approval-resume.ts';
import { takeRejected, takeWaiting } from './branches.ts';
import type { PipelineCore } from './core.ts';
import { traceFinish } from './trace.ts';
import { abortPromise, type End, fail, final, type Prepared, Stop } from './types.ts';

/** The job's reason while its result waits for a person. */
export const WAITING_FOR_APPROVAL = 'waiting for approval';

const DAY_MS = 86_400_000;

/** How often the server rejects the parked results past their time. */
export const APPROVAL_EXPIRY_CHECK_MS = 60_000;

export type ApprovalAnswer =
  | { kind: 'approved'; by: string }
  | { kind: 'rejected'; by: string }
  | { kind: 'expired' };

/** A waiting job: how to answer it, and its reminder until that has run (or none). */
interface Waiter {
  resolve: (answer: ApprovalAnswer) => void;
  remind: (() => void) | null;
}

/** The jobs whose results wait for a person now, and the way to answer each (in memory). */
export class ApprovalDesk {
  private readonly waiting = new Map<string, Waiter>();

  /**
   * The answer for `jobId`; throws Stop when the job is canceled or the server stops first. The
   * job is waiting (answerable) as soon as this is called, before its first await. `remind` runs
   * at most once, on `remind(jobId)` while the job waits.
   */
  async wait(jobId: string, signal: AbortSignal, remind?: () => void): Promise<ApprovalAnswer> {
    const stopped = abortPromise(signal);
    const answered = new Promise<ApprovalAnswer>((resolve) => {
      this.waiting.set(jobId, { resolve, remind: remind ?? null });
    });
    try {
      const first = await Promise.race([answered, stopped.promise]);
      if (first === 'aborted') throw new Stop();
      return first;
    } finally {
      this.waiting.delete(jobId);
      stopped.dispose();
    }
  }

  /** The job waits for its answer now. */
  has(jobId: string): boolean {
    return this.waiting.has(jobId);
  }

  /** Answers a waiting job; false when it is not waiting (answered already, or never parked). */
  answer(jobId: string, answer: ApprovalAnswer): boolean {
    const waiter = this.waiting.get(jobId);
    if (!waiter) return false;
    this.waiting.delete(jobId);
    waiter.resolve(answer);
    return true;
  }

  /**
   * Runs a waiting job's reminder (the steps behind Approval's Waiting, once more); false when the
   * job does not wait, has no reminder or had it already.
   */
  remind(jobId: string): boolean {
    const waiter = this.waiting.get(jobId);
    const remind = waiter?.remind ?? null;
    if (!waiter || remind === null) return false;
    waiter.remind = null;
    remind();
    return true;
  }
}

const daysText = (n: number): string => `${n} ${n === 1 ? 'day' : 'days'}`;

/**
 * Parks the verified output and waits for the answer. Approved: the finish steps go on. Rejected
 * or expired: the output is discarded, the steps behind Rejected run and the original is kept.
 * The notify steps behind Waiting run once the lane is released, while the answer can already
 * come in, and once more as a reminder a day before the result expires (a wait of more than a
 * day; see `ApprovalDesk.remind`). The answer is acted on after the steps that are running end.
 * A result that would take the parked results past `TRANSCODA_APPROVAL_MAX_GB` is not parked:
 * the job fails and the original stays. Throws Stop on a cancel (the parked row goes; the
 * pipeline removes the temp dir) or a shutdown (nothing is written: the row and the temp dir stay,
 * and the job is picked up again after the restart).
 *
 * `resumed`: the job parked before a restart and is picked up again (`Pipeline.resume`). Its row,
 * expiry and trace are kept as they are, it is not measured against the limit again (its bytes
 * count already), and the steps behind Waiting do not run again; only the reminder still may.
 */
export async function awaitApproval(
  core: PipelineCore,
  job: JobRow,
  ctl: JobControl,
  p: Prepared,
  action: ApprovalAction,
  gate: GateBranch | undefined,
  afterBytes: number,
  { actionIndex, resumed }: { actionIndex: number; resumed: { expiresAt: string } | null },
): Promise<{ kind: 'approved'; job: JobRow } | { kind: 'end'; end: End }> {
  const { db, config } = core.deps;
  const desk = core.deps.approvals;
  if (!desk) throw new Error('an Approval step ran without an approval desk');
  const at = { nodeId: action.nodeId, workflowPath: action.workflowPath, source: 'core' } as const;
  const waits = gate !== undefined && gate.waitingActions.length > 0;
  let expiresAt: string;
  if (resumed !== null) {
    expiresAt = resumed.expiresAt;
  } else {
    const limit = config.approvalMaxBytes;
    if (parkedBytes(db) + afterBytes > limit) {
      const why = `approval: results waiting for approval would take more than ${fmtBytes(limit)}; this one was discarded`;
      return { kind: 'end', end: fail(final('workflow', why)) };
    }
    const now = core.deps.now();
    expiresAt = new Date(now.getTime() + action.expireAfterDays * DAY_MS).toISOString();
    insertApproval(
      db,
      {
        jobId: job.id,
        nodeId: action.nodeId,
        parkedAt: now.toISOString(),
        expiresAt,
        beforeBytes: p.fp.sizeBytes,
        afterBytes,
        plan: p.plan,
        outputProbe: p.outputProbe && (jobProbeOf(p.outputProbe) as unknown as JsonValue),
      },
      parkedJobOf(core, job, p, actionIndex),
    );
    job = core.update(job, ctl, { reason: WAITING_FOR_APPROVAL });
    traceFinish(core, job, ctl, {
      ...at,
      port: waits ? APPROVAL_WAITING_PORT : null,
      reason: `Approval: waiting for a person, at most ${daysText(action.expireAfterDays)}`,
    });
  }
  // Nothing runs for the job while it waits: the next file takes its lane.
  ctl.releaseLane?.();
  // The steps behind Waiting, one run after the other; never rejects. What they add to the job
  // (warnings, its walk) is kept in the row's snapshot for a restart.
  let steps: Promise<void> = Promise.resolve();
  const runWaiting = (reminder: boolean) => {
    if (!gate || !waits) return;
    steps = steps
      .then(() => takeWaiting(core, job, ctl, p, gate, action, { expiresAt, reminder }, afterBytes))
      .catch((err: unknown) => {
        const text = `Approval\u2019s Waiting: ${err instanceof Error ? err.message : String(err)}`;
        core.warnNode(job, p, at, text);
      })
      .then(() => {
        // A shutdown writes nothing; an answer or cancel waits for these steps before the row goes.
        if (ctl.signal.aborted) return;
        try {
          setApprovalResume(db, job.id, parkedJobOf(core, job, p, actionIndex));
        } catch (err) {
          core.deps.log.warn({ msg: 'parked job not saved', job: job.id, error: String(err) });
        }
      });
  };
  // Waiting from here on (an answer is never lost), and then the steps behind Waiting (once: a
  // job picked up after a restart had them already).
  const answered = desk.wait(job.id, ctl.signal, () => runWaiting(true));
  if (resumed === null) runWaiting(false);
  let answer: ApprovalAnswer;
  try {
    answer = await answered;
  } catch (err) {
    await steps;
    if (ctl.stopReason() === 'cancel') deleteApproval(db, job.id);
    throw err;
  }
  // A reminder or notice still sending finishes first: the answer's steps never overlap it.
  await steps;
  deleteApproval(db, job.id);
  job = core.update(job, ctl, { reason: null });
  if (answer.kind === 'approved') {
    traceFinish(core, job, ctl, {
      ...at,
      port: 'pass',
      reason: `Approval: approved by ${answer.by}`,
    });
    // A job paused while it waited stays held until it is resumed.
    await core.waitWhilePaused(ctl);
    return { kind: 'approved', job };
  }
  const why =
    answer.kind === 'rejected'
      ? `rejected by ${answer.by}`
      : `not approved within ${daysText(action.expireAfterDays)}`;
  const extra = await takeRejected(core, job, ctl, p, gate, action, why, afterBytes);
  return { kind: 'end', end: await core.keepOriginal(job, ctl, p, why, extra, afterBytes) };
}

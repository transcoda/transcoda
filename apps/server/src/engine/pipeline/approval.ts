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
  setApprovalResume,
} from '../../db/repos/jobs/jobs.ts';
import { APPROVAL_WAITING_PORT } from '../../nodes/availability.ts';
import type { ApprovalAction, EngineFinishAction } from '../../nodes/core/approval.ts';
import { jobProbeOf } from '../media/probe.ts';
import { mustWaitForRoom } from '../queue/approval-room.ts';
import type { ExecuteOutcome, JobControl } from '../queue/scheduler.ts';
import type { GateBranch } from '../walk/walk.ts';
import { parkedJobOf } from './approval-resume.ts';
import { takeRejected, takeWaiting } from './branches.ts';
import type { PipelineCore } from './core.ts';
import { traceFinish } from './trace.ts';
import { abortPromise, type End, fail, final, type Prepared, Stop } from './types.ts';

/** The job's reason while its result waits for a person. */
export const WAITING_FOR_APPROVAL = 'waiting for approval';

/** The start of a queued job's reason while it waits for room to park its result. */
export const WAITING_FOR_APPROVAL_ROOM = 'waiting for room for approval';

/**
 * Why a job waits in the queue for room: its result of about `needBytes` (`measured`: an encode
 * that was discarded; `expected`: an estimate before encoding) and the room free now. `keptBytes`:
 * what a held job ahead of it needs, kept for that job first.
 */
export function roomWaitReason(
  needBytes: number,
  freeBytes: number,
  limitBytes: number,
  how: 'measured' | 'expected',
  keptBytes = 0,
): string {
  const need =
    how === 'measured'
      ? `the result took ${fmtBytes(needBytes)} and was discarded`
      : `the result needs about ${fmtBytes(needBytes)}`;
  const kept =
    keptBytes > 0 ? `, kept first for a job ahead of it that needs ${fmtBytes(keptBytes)}` : '';
  return `${WAITING_FOR_APPROVAL_ROOM}: ${need}, ${fmtBytes(Math.max(0, freeBytes))} of ${fmtBytes(limitBytes)} free${kept}; it runs again once results waiting for approval are answered`;
}

const DAY_MS = 86_400_000;

/** How often the server rejects the parked results past their time. */
export const APPROVAL_EXPIRY_CHECK_MS = 60_000;

/** Who answered a parked result: the person, and the API token when it came through one. */
export interface Answerer {
  userId: string;
  username: string;
  tokenId: string | null;
  tokenName: string | null;
}

/** The trace's words for who answered: "ada", or "ada via token 'home-assistant'". */
export function answererText(by: Answerer): string {
  return by.tokenName === null ? by.username : `${by.username} via token '${by.tokenName}'`;
}

export type ApprovalAnswer =
  | { kind: 'approved'; by: Answerer }
  | { kind: 'rejected'; by: Answerer }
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
 * A result that would take the parked results (and the other jobs' claims) past
 * `TRANSCODA_APPROVAL_MAX_GB` is not parked: it is discarded and the job goes back to the queue,
 * held until there is room (the scheduler lets it go then); one larger than the whole limit fails
 * the job. The original stays either way. Throws Stop on a cancel (the parked row goes; the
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
  const { db } = core.deps;
  const desk = core.deps.approvals;
  if (!desk) throw new Error('an Approval step ran without an approval desk');
  const at = { nodeId: action.nodeId, workflowPath: action.workflowPath, source: 'core' } as const;
  const waits = gate !== undefined && gate.waitingActions.length > 0;
  let expiresAt: string;
  if (resumed !== null) {
    expiresAt = resumed.expiresAt;
  } else {
    const room = core.approvalRoom;
    const limit = room.limitBytes;
    if (afterBytes > limit) {
      // No amount of waiting makes room for it.
      const why = `approval: the result (${fmtBytes(afterBytes)}) is larger than the ${fmtBytes(limit)} results waiting for approval may take; it was discarded`;
      return { kind: 'end', end: fail(final('workflow', why)) };
    }
    // The room as it is, without what a held job waits for: the job was let encode on its claim,
    // and its result is not thrown away for a job held after it started.
    const free = room.free(job.id);
    if (mustWaitForRoom(afterBytes, free, limit)) {
      // Not parked: the job goes back to the queue, held, and runs again once room frees up.
      core.deps.log.info({ msg: 'no room to park the result', job: job.id, afterBytes, free });
      return {
        kind: 'end',
        end: {
          kind: 'requeue',
          reason: roomWaitReason(afterBytes, free, limit, 'measured'),
          approvalRoomBytes: afterBytes,
        },
      };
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
    // Its claim is in the parked bytes now.
    room.settle(job.id);
    job = core.update(job, ctl, { reason: WAITING_FOR_APPROVAL });
    traceFinish(core, job, ctl, {
      ...at,
      port: waits ? APPROVAL_WAITING_PORT : null,
      reason: `Approval: waiting for a person, at most ${daysText(action.expireAfterDays)}`,
    });
  }
  // The video of a job that only writes subtitle files is the original: its size is the result's
  // for the steps behind Waiting and Rejected; the parked files' size is only the room it takes.
  const keptBytes = p.sidecarsOnly ? p.fp.sizeBytes : afterBytes;
  // Nothing runs for the job while it waits: the next file takes its lane.
  ctl.releaseLane?.();
  // The steps behind Waiting, one run after the other; never rejects. What they add to the job
  // (warnings, its walk) is kept in the row's snapshot for a restart.
  let steps: Promise<void> = Promise.resolve();
  const runWaiting = (reminder: boolean) => {
    if (!gate || !waits) return;
    steps = steps
      .then(() => takeWaiting(core, job, ctl, p, gate, action, { expiresAt, reminder }, keptBytes))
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
    if (ctl.stopReason() === 'cancel' && deleteApproval(db, job.id)) core.approvalRoom.freed();
    throw err;
  }
  // A reminder or notice still sending finishes first: the answer's steps never overlap it.
  await steps;
  // Its room goes to the jobs held for it.
  if (deleteApproval(db, job.id)) core.approvalRoom.freed();
  job = core.update(job, ctl, { reason: null });
  if (answer.kind === 'approved') {
    traceFinish(core, job, ctl, {
      ...at,
      port: 'pass',
      reason: `Approval: approved by ${answererText(answer.by)}`,
    });
    // A job paused while it waited stays held until it is resumed.
    await core.waitWhilePaused(ctl);
    return { kind: 'approved', job };
  }
  const why =
    answer.kind === 'rejected'
      ? `rejected by ${answererText(answer.by)}`
      : `not approved within ${daysText(action.expireAfterDays)}`;
  const extra = await takeRejected(core, job, ctl, p, gate, action, why, keptBytes);
  return { kind: 'end', end: await core.keepOriginal(job, ctl, p, why, extra, keptBytes) };
}

/**
 * About how large the result an Approval step parks will be, before encoding: the estimate from
 * this workflow's recent results (else the source's size), but never more than a size gate
 * before the Approval lets through. Null when the job reaches no Approval before a write (it never
 * parks).
 */
export function expectedParkedBytes(
  actions: readonly EngineFinishAction[],
  beforeBytes: number,
  estimatedBytes: number | null,
): number | null {
  let bound = Number.POSITIVE_INFINITY;
  for (const a of actions) {
    if (a.kind === 'replace' || a.kind === 'move-copy') return null;
    // A gate that passed saved at least its share, so the result is at most the rest.
    if (a.kind === 'size-gate') {
      bound = Math.min(bound, Math.floor((beforeBytes * (100 - a.minSavingPercent)) / 100));
    }
    if (a.kind === 'approval') return Math.max(0, Math.min(bound, estimatedBytes ?? beforeBytes));
  }
  return null;
}

/**
 * Before encoding: a job whose result would not have room to wait for approval goes back to the
 * queue, held, instead of encoding a result that would be discarded (its reason says so). The room
 * it sees leaves out what the first held job ahead of it needs (`ApprovalRoom.freeFor`). One
 * that fits claims its room until it parks or leaves, so the next jobs count it. Null: go on.
 */
export function holdForApprovalRoom(
  core: PipelineCore,
  job: JobRow,
  actions: readonly EngineFinishAction[],
  beforeBytes: number,
  estimatedBytes: number | null,
): ExecuteOutcome | null {
  // A test encode stops before the Approval: it never parks.
  if (job.dryRun) return null;
  const need = expectedParkedBytes(actions, beforeBytes, estimatedBytes);
  if (need === null) return null;
  const room = core.approvalRoom;
  // Less the room the first held job ahead of it waits for: the rule the scheduler releases by.
  const free = room.freeFor(job.id);
  if (mustWaitForRoom(need, free, room.limitBytes)) {
    core.deps.log.info({ msg: 'no room to park the result; held', job: job.id, need, free });
    const raw = room.free(job.id);
    return {
      requeue: {
        reason: roomWaitReason(need, raw, room.limitBytes, 'expected', raw - free),
        approvalRoomBytes: need,
      },
    };
  }
  room.claim(job.id, need);
  return null;
}

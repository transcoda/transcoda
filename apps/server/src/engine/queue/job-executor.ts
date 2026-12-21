// What the scheduler asks of the job executor (the pipeline), and the control it hands each job
// it runs: stop reason, pause, lanes, the process and the node at work.
import type { Lane } from '@transcoda/shared';
import type { EncodeSlot } from '../../capabilities/devices.ts';
import type { JobRow } from '../../db/repos/jobs/jobs.ts';
import type { RunnerProcess } from '../encode/process.ts';
import type { CurrentNode } from '../events.ts';
import type { SlotFit } from './slots.ts';

export interface JobExecutor {
  /**
   * Probe, decide and build; resolves with the lane to run in and the slots the job fits (absent:
   * `gpu`), `final` when the job ended (dry run, nothing to do, failed, cancelled), or a requeue
   * (a plugin hook failed in a way a second attempt may fix; nothing was written).
   */
  prepare(
    job: JobRow,
    ctl: JobControl,
  ): Promise<{ lane: Lane; fit?: SlotFit } | { final: true } | ExecuteOutcome>;
  /**
   * Encode, verify and finish; records the job's final state (nothing on a shutdown), or asks for
   * the job to go back to the queue: the scheduler writes that once the lane is released.
   * `slot`: the encode slot the job got, with its GPU (null for quick).
   */
  execute(
    job: JobRow,
    lane: Lane,
    ctl: JobControl,
    slot: EncodeSlot | null,
  ): Promise<ExecuteOutcome | null>;
  /**
   * Whether a remote worker's slot (`slot.worker`) can run the job's encode, as it was prepared:
   * the worker's ffmpeg has what the plan needs, and it takes that kind of encode. Asked only for
   * remote slots; absent: every slot runs every job.
   */
  runsOn?(job: JobRow, slot: EncodeSlot): boolean;
  /**
   * Picks up a job whose result an Approval step parked before a restart: it waits again, and
   * finishes as `execute` does once answered. Absent: such a job fails as an internal error.
   */
  resume?(job: JobRow, ctl: JobControl): Promise<ExecuteOutcome | null>;
  /**
   * Cleans up after a job the scheduler itself recorded as `cancelled` once it had been prepared
   * or started (a cancelled ready job, or an executor that settled without a final state after a
   * cancel): its temp dir. Errors are logged.
   */
  discard?(job: JobRow): Promise<void>;
}

export type StopReason = 'cancel' | 'shutdown';
/** Back to the queue (`queued`, not paused, no lane/progress/finish time) with this patch. */
export interface ExecuteOutcome {
  /**
   * `failedGpus`: the GPUs the job's encode failed on, skipped when it is placed again.
   * `approvalRoomBytes`: the job waits, held, until its result of about this size has room to wait
   * for approval (engine/queue/approval-room.ts).
   */
  requeue: {
    reason: string;
    attempt?: number;
    requeues?: number;
    failedGpus?: string[];
    approvalRoomBytes?: number;
  };
}

export interface JobControl {
  /** Aborted with `reason: StopReason`. */
  readonly signal: AbortSignal;
  readonly stopReason: () => StopReason | null;
  /** The job is paused by the user (not by a queue pause). */
  readonly paused: () => boolean;
  /** The process now running for the job (null when it ended); pause/kill reach it from here on. */
  attach(p: RunnerProcess | null): void;
  /** Sets the node the job is at and publishes `job.changed`. */
  setCurrentNode(node: CurrentNode | null): void;
  /** Publishes `job.changed` for a row the executor just wrote (with the current node). */
  changed(job: JobRow): void;
  /**
   * The job is done with the GPU (encoded): its encode slot goes to the next job while this one
   * finishes (verify, replace, recycle, plugin steps) without a lane. Once per job; a retry is
   * queued again and waits for a slot. No effect for a quick job.
   */
  releaseEncoder?(): void;
  /**
   * The job waits without work for its lane (an Approval step holds its result for a person): it
   * gives up its lane, the quick lane too, for good, and finishes without one. Once per job.
   */
  releaseLane?(): void;
  /**
   * Something was written outside the temp dir (the original replaced, or a move or copy made):
   * a cancel from here on cannot undo it, so a bulk cancel leaves the job to finish.
   */
  markWritten?(): void;
}

/**
 * `already`: a cancel is already under way (the job was not running anything new to stop).
 * `writing`: asked with `beforeWrite` of a job replacing its file or past its first write; nothing
 * was done. `not-active`: finished, unknown, or the server is stopping.
 */
export type CancelResult = 'ok' | 'already' | 'writing' | 'not-active';

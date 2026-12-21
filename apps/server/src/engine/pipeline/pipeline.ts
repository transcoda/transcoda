// The job executor: probe → decide → build (prepare), then encode → verify → finish actions
// (execute). Every phase change is written to the job row and published; every trace entry too.
// Each phase lives in its own module (pipeline-prepare, -encode, -output, -steps, -branches,
// -trace); the state they share is PipelineCore (pipeline-core.ts).
import { basename, dirname } from 'node:path';
import { finishPhaseRank, type Lane, RENDER_DONE_PORT, TRACE_CANCELED } from '@transcoda/shared';
import { type EncodeSlot, slotGpuLabel } from '../../capabilities/devices.ts';
import {
  deleteApproval,
  findApproval,
  findJob,
  hasReplaceJournal,
  type JobRow,
} from '../../db/repos/jobs/jobs.ts';
import { isWithin, MAX_SIDECAR_BYTES } from '../files/paths.ts';
import { APPROVAL_RESTART_TRACE, approvalRestartReason } from '../files/sweep.ts';
import {
  coverExtractArgs,
  deviceVendor,
  encoderUsable,
  kept,
  RenderError,
  retarget,
} from '../model/model.ts';
import type { ExecuteOutcome, JobControl, JobExecutor, SlotFit } from '../queue/scheduler.ts';
import { actionNode } from '../walk/walk.ts';
import { awaitApproval } from './approval.ts';
import { preparedFromParked, readParkedJob } from './approval-resume.ts';
import { BranchRun } from './branch-outputs.ts';
import { takeElse, takeQualityElse } from './branches.ts';
import { PipelineCore } from './core.ts';
import { convertDolbyVision } from './dolby-vision.ts';
import { coverFailure, coverTimeoutMs, encode } from './encode.ts';
import { measureLoudness } from './loudness.ts';
import { moveCopy, recycleSidecarsAfterReplace, replace } from './output.ts';
import { runPrepare } from './prepare.ts';
import { decideQualityGate } from './quality-gate.ts';
import { searchQuality } from './quality-search.ts';
import { remotePlan } from './remote.ts';
import {
  dropBeforeReplace,
  extractedBytes,
  extractSidecars,
  installAfterReplace,
  sidecarsOnlyNote,
  stageBeforeReplace,
  writeAfterMoveCopy,
  writeBesideOriginal,
} from './sidecars.ts';
import { afterReplace, finishWritten, notify, pluginStep } from './steps.ts';
import {
  recordElseBranch,
  traceFinish,
  traceGateAfterTrackChanges,
  traceGatePass,
  traceGateSidecarsOnly,
  traceStopped,
  traceTrackChanges,
} from './trace.ts';
import { trackChangesFor, trackChangesReason, writeTrackChanges } from './track-changes.ts';
import {
  type End,
  encodeArgsOf,
  type Failure,
  fail,
  final,
  message,
  NEVER_WRITES,
  type PipelineDeps,
  type Prepared,
  renderInputOf,
  resultOf,
  retryable,
  SETTLED,
  Stop,
  savingPercent,
  setArgs,
  stoppedBefore,
  type Written,
} from './types.ts';

export { type Answerer, APPROVAL_EXPIRY_CHECK_MS, ApprovalDesk } from './approval.ts';
export { laneFor, pictureOf, sizeGateDecides } from './plan.ts';
export { redactUrl } from './steps.ts';
export { logPathFor, type PipelineDeps } from './types.ts';

import { verifyEncoded } from './output.ts';

export class Pipeline implements JobExecutor {
  private readonly core: PipelineCore;

  constructor(deps: PipelineDeps) {
    this.core = new PipelineCore(deps);
  }

  // ---- prepare ----

  async prepare(
    job: JobRow,
    ctl: JobControl,
  ): Promise<{ lane: Lane; fit: SlotFit } | { final: true } | ExecuteOutcome> {
    // A new attempt (or a requeue) starts without the last one's node problems.
    this.core.nodeProblems.delete(job.id);
    try {
      return await runPrepare(this.core, job, ctl);
    } catch (err) {
      if (err instanceof Stop) return { final: true };
      throw err;
    }
  }

  // ---- execute ----

  async execute(
    job: JobRow,
    _lane: Lane,
    ctl: JobControl,
    slot: EncodeSlot | null = null,
  ): Promise<ExecuteOutcome | null> {
    const p = this.core.prepared.get(job.id);
    if (!p) throw new Error(`job ${job.id} was not prepared`);
    p.slot = slot;
    p.remote = undefined;
    if (slot?.worker) {
      // A remote worker's slot: the argv rendered for that worker (pipeline/remote.ts).
      const plan = remotePlan(p, slot);
      if ('why' in plan) {
        // The worker changed since the slot was granted (a new hello): back to the queue, where
        // the next grant asks again.
        const reason = `${slot.worker.name} cannot run it now: ${plan.why}`;
        return this.run(job, ctl, p, async () => ({ kind: 'requeue', reason }));
      }
      if (plan.model !== p.model) {
        p.model = plan.model;
        p.plan = p.replan(plan.model);
      }
      p.remote = plan.render;
      setArgs(p, plan.rendered, this.core.deps.config.ffmpegPath);
      // "Encoded on" names the worker, and the GPU when the video encodes on it.
      const encodedOn = plan.onGpu
        ? slotGpuLabel(slot, this.core.deps.capabilities())
        : slot.worker.name;
      if (job.encodedOn !== encodedOn) job = this.core.update(job, ctl, { encodedOn });
      return this.run(job, ctl, p, () => this.runExecute(job, ctl, p));
    }
    // A job that only writes subtitle files encodes nothing: there is no argv to move to a GPU.
    if (slot !== null && !p.sidecarsOnly) {
      // The slot's GPU is known only now: the argv rendered at Build names none (or the pinned one).
      const { device } = slot;
      const vendor = deviceVendor(device);
      let encodedOn: string | null = null;
      if (device !== null && vendor !== null) {
        // Auto's encoders move to the slot's vendor; a named encoder never does. Null (ffmpeg
        // lacks the target) or a target that cannot render: the job encodes as built (prepare's
        // fit keeps such a job off the other vendor's slots, so this is a last resort).
        // Auto never picks VA-API, so nothing moves to an AMD GPU.
        const caps = this.core.capabilitiesOf();
        const usable = caps.encoders.filter((e) => encoderUsable(e, caps));
        const target =
          vendor === 'amd'
            ? p.model
            : (retarget(p.model, p.autoStreams, vendor, usable) ?? p.model);
        const moved = target === p.model ? null : this.core.renderFor(p, target, device);
        const { ffmpegPath } = this.core.deps.config;
        if (moved) {
          p.model = target;
          p.plan = p.replan(target);
          setArgs(p, moved, ffmpegPath);
        } else {
          if (target !== p.model) {
            this.core.deps.log.warn({
              msg: `could not render for the ${vendor} GPU; encoding as built`,
              job: job.id,
            });
          }
          try {
            setArgs(p, encodeArgsOf({ ...renderInputOf(p), device }), ffmpegPath);
          } catch (err) {
            // A plan that cannot run on this GPU (a shader upscale where libplacebo does not run).
            if (!(err instanceof RenderError)) throw err;
            const failure = final('encode', `render: ${err.message}`);
            return this.run(job, ctl, p, async () => ({ kind: 'fail', failure }));
          }
        }
        // Only a job that encodes on that GPU names it: not a software encode, not the other
        // vendor's encoder. VA-API runs on an Intel GPU's render node too.
        const suffix =
          vendor === 'nvidia' ? /_nvenc$/ : vendor === 'intel' ? /_(qsv|vaapi)$/ : /_vaapi$/;
        const onGpu = kept(p.model).some(
          (s) => s.type === 'video' && s.mode === 'convert' && suffix.test(s.encoder ?? ''),
        );
        if (onGpu) encodedOn = slotGpuLabel(slot, this.core.deps.capabilities());
      }
      // A retry clears what an earlier attempt recorded.
      if (job.encodedOn !== encodedOn) job = this.core.update(job, ctl, { encodedOn });
    }
    return this.run(job, ctl, p, () => this.runExecute(job, ctl, p));
  }

  /** Whether a remote worker's slot can run the job's encode as prepared (pipeline/remote.ts). */
  runsOn(job: JobRow, slot: EncodeSlot): boolean {
    const p = this.core.prepared.get(job.id);
    return p !== undefined && !('why' in remotePlan(p, slot));
  }

  /**
   * Picks up a job whose result an Approval step parked before a restart (the startup sweep kept
   * its row and its temp dir): from the row's snapshot it waits again at that Approval, with the
   * same expiry and without running the steps behind Waiting again, and the finish steps go on
   * from there once it is answered. A snapshot that cannot be used fails the job as interrupted;
   * the result is discarded and the original is untouched.
   */
  async resume(job: JobRow, ctl: JobControl): Promise<ExecuteOutcome | null> {
    const { db } = this.core.deps;
    const row = findApproval(db, job.id);
    const read = row
      ? readParkedJob(this.core, job)
      : ({ ok: false, reason: 'its parked result is gone' } as const);
    if (!read.ok || row === null) {
      await this.core.removeTemp(job.id);
      deleteApproval(db, job.id);
      if (row !== null) {
        traceFinish(this.core, job, ctl, {
          nodeId: row.nodeId,
          workflowPath: [],
          source: 'core',
          port: null,
          reason: `failed: ${APPROVAL_RESTART_TRACE}`,
        });
      }
      this.core.finish(job, ctl, 'failed', {
        code: 'interrupted',
        reason: approvalRestartReason(read.ok ? null : read.reason),
      });
      return null;
    }
    const p = preparedFromParked(this.core, job, read.parked);
    this.core.prepared.set(job.id, p);
    ctl.setCurrentNode(p.runningNode);
    const resumed = { expiresAt: row.expiresAt };
    const from = read.parked.actionIndex;
    return this.run(job, ctl, p, () => this.runFinish(job, ctl, p, row.afterBytes, from, resumed));
  }

  /** Runs `body` and records how it ended: its outcome, a cancel, or an unexpected error. */
  private async run(
    job: JobRow,
    ctl: JobControl,
    p: Prepared,
    body: () => Promise<End>,
  ): Promise<ExecuteOutcome | null> {
    try {
      return await this.conclude(job, ctl, p, await body());
    } catch (err) {
      if (err instanceof Stop) {
        if (ctl.stopReason() === 'cancel') await this.cancelled(job, ctl, p);
        // shutdown: no database write and no cleanup; the startup sweep settles the job.
        return null;
      }
      // Unexpected: fail the job here (temp removed) rather than leaving it to the scheduler —
      // unless something was written already: then it is done, with the error as its problem.
      this.core.deps.log.error({ msg: 'job pipeline failed', job: job.id, error: message(err) });
      if (p.written !== null) {
        p.written.problems.push(`internal error: ${message(err)}`);
        await finishWritten(this.core, job, ctl, p, p.written);
        return null;
      }
      return this.conclude(job, ctl, p, {
        kind: 'fail',
        failure: final('internal', `internal error: ${message(err)}`),
      });
    } finally {
      if (ctl.stopReason() !== 'shutdown') this.core.prepared.delete(job.id);
      // Whatever it claimed for approval is free again (a job that parked dropped it already).
      this.core.approvalRoom.settle(job.id);
    }
  }

  /** Deletes the temp dir of a job cancelled while ready, and records its result. */
  async discard(job: JobRow): Promise<void> {
    const p = this.core.prepared.get(job.id);
    this.core.prepared.delete(job.id);
    this.core.gpuWarnings.delete(job.id);
    this.core.nodeProblems.delete(job.id);
    this.core.approvalRoom.settle(job.id);
    await this.core.removeTemp(job.id);
    if (p)
      this.core.recordResult(job, p.fp, { ...resultOf(p), outcome: 'cancelled', logPath: null });
    this.core.sourceHashes.delete(job.id);
  }

  /** Turns how execute ended into the job's outcome; temp goes first (a retry reuses the dir). */
  private async conclude(
    job: JobRow,
    ctl: JobControl,
    p: Prepared,
    end: End,
  ): Promise<ExecuteOutcome | null> {
    if (end.kind === 'settled') return null;
    await this.core.removeTemp(job.id);
    if (end.kind === 'requeue') {
      const { reason, requeues, failedGpus, approvalRoomBytes } = end;
      return {
        requeue: {
          reason,
          ...(requeues !== undefined ? { requeues } : {}),
          ...(failedGpus !== undefined ? { failedGpus } : {}),
          ...(approvalRoomBytes !== undefined ? { approvalRoomBytes } : {}),
        },
      };
    }
    const f = end.failure;
    const row = findJob(this.core.deps.db, job.id) ?? job;
    // Retried once when it may help; never while a replace journal exists (the sweep owns it).
    if (f.retry && row.attempt === 1 && !hasReplaceJournal(this.core.deps.db, job.id)) {
      return { requeue: { reason: f.reason, attempt: 2 } };
    }
    traceStopped(this.core, row, ctl, p, `failed: ${f.reason}`);
    this.core.finish(
      row,
      ctl,
      'failed',
      { code: f.code, reason: f.reason, warnings: [...p.warnings, ...(f.warnings ?? [])] },
      resultOf(p),
    );
    return null;
  }

  /** Runs the job to its end. Throws Stop on an abort before anything was written. */
  private async runExecute(job: JobRow, ctl: JobControl, p: Prepared): Promise<End> {
    if (job.dryRun && !job.testEncode) throw new Error('a plan-only dry run reached execute');
    const { fs, config } = this.core.deps;
    this.core.stopIfAborted(ctl);
    await fs.mkdir(p.tempDir);
    await fs.mkdir(dirname(p.logPath));
    // Each attempt has its own log, truncated at the start (a requeue reuses the attempt's).
    await fs.truncate(p.logPath);
    this.core.stopIfAborted(ctl);
    // Copying sidecars, extracting covers, encoding and verifying are the Render's work: it is the
    // node reported as current (the page lights it) and the one a failure or cancel is traced on.
    // A walk without a Render (a workflow from before it) has its encoding node in that role.
    p.runningNode =
      p.renderNodeId === null ? p.lastBuildNode : { nodeId: p.renderNodeId, workflowPath: [] };
    ctl.setCurrentNode(p.runningNode);
    job = this.core.update(job, ctl, { state: 'encoding', progress: null });
    if (p.sidecarsOnly) return this.runSidecarsOnly(job, ctl, p);

    // Sidecars are copied (open handle checked, no symlink, size capped) before anything reads them.
    for (const [n, copy] of p.extraInputFiles) {
      const original = p.model.extraInputs?.[n - 1]?.path ?? '';
      try {
        // Only a realpath inside the library: a symlinked parent directory would lead elsewhere
        // (O_NOFOLLOW only guards the last component).
        if (!isWithin(original, p.library.path) || (await fs.realpath(original)) !== original) {
          throw new Error('its path is not a real path in the library');
        }
        await fs.copyRegular(original, copy, MAX_SIDECAR_BYTES);
      } catch (err) {
        return fail(
          final(
            'encode',
            `render: subtitle file ${basename(original)} cannot be used: ${message(err)}`,
          ),
        );
      }
    }

    // Covers for an mkv output are extracted into the temp dir first (ffmpeg attaches files).
    for (const [index, path] of p.coverFiles) {
      try {
        await this.core.exec(
          config.ffmpegPath,
          coverExtractArgs(p.realPath, index, path),
          ctl.signal,
          coverTimeoutMs(p.probe.sizeBytes),
        );
      } catch (err) {
        this.core.stopIfAborted(ctl);
        return fail(final('encode', coverFailure(err, index, coverTimeoutMs(p.probe.sizeBytes))));
      }
      this.core.stopIfAborted(ctl);
      if (!(await fs.exists(path))) {
        return fail(
          final('encode', `render: cover video #${index} needs its extracted image file`),
        );
      }
    }

    // Subtitle files to write next to the video are extracted from the source now; the write
    // step puts them in place.
    const unextracted = await extractSidecars(this.core, ctl, p);
    if (unextracted !== null) return unextracted;

    // A Dolby Vision conversion writes the converted video the encode reads in its place.
    const unconverted = await convertDolbyVision(this.core, job, ctl, p);
    if (unconverted !== null) return unconverted;
    // Two-pass loudness normalization measures its tracks first, and renders the argv again.
    const unmeasured = await measureLoudness(this.core, job, ctl, p);
    if (unmeasured !== null) return unmeasured;
    // Kept test outputs never hold up a real job: the oldest go while scratch space is low
    // (before the quality search, whose samples need the space too).
    if (!job.dryRun) await this.core.deps.testOutputs?.makeRoom();
    // Encode video's VMAF mode finds its quality on samples, and renders the argv again.
    const unsearched = await searchQuality(this.core, job, ctl, p);
    if (unsearched !== null) return unsearched;
    const encoded = await encode(this.core, job, ctl, p);
    if (encoded !== null) return encoded;
    // Encoded: the GPU is free for the next file while this one is verified and finishes. A retry
    // after a failed verify is queued again and waits for a slot like any job.
    ctl.releaseEncoder?.();

    // Verify. A pause outside ffmpeg (no process to stop) holds the job before verify and before
    // the finish actions until it is resumed.
    job = this.core.update(job, ctl, { state: 'verifying', progress: null });
    await this.core.waitWhilePaused(ctl);
    const unverified = await verifyEncoded(this.core, job, ctl, p);
    if (unverified !== null) return unverified;
    // Finish actions, in order. Once something was written, nothing is retried any more: a later
    // failure (or a stop) ends the job `done` with that problem as its reason and a warning.
    const afterBytes = (await fs.stat(p.outputPath)).size;
    // A test-encode stops here: the gates decide on the measured size, nothing is written.
    if (job.dryRun) return this.endTestEncode(job, ctl, p, afterBytes);
    // Rendered only for its Damaged side: a good file is kept, and Done's steps (none write)
    // do not run, as when prepare ends such a path.
    if (!p.writes) return this.core.keepOriginal(job, ctl, p, NEVER_WRITES, [], afterBytes);
    await this.core.waitWhilePaused(ctl);
    this.core.stopIfAborted(ctl);
    return this.runFinish(job, ctl, p, afterBytes, 0, null);
  }

  /**
   * A job whose only change is writing subtitle files (`p.sidecarsOnly`): they are extracted from
   * the source, and nothing is encoded or verified; the video is never remuxed. The finish steps
   * then write the files next to the original (or the copy) and leave the video as it is.
   */
  private async runSidecarsOnly(job: JobRow, ctl: JobControl, p: Prepared): Promise<End> {
    const unextracted = await extractSidecars(this.core, ctl, p);
    if (unextracted !== null) return unextracted;
    ctl.releaseEncoder?.();
    p.runningNode = null;
    if (p.renderNodeId !== null) {
      traceFinish(this.core, job, ctl, {
        nodeId: p.renderNodeId,
        workflowPath: [],
        source: 'core',
        port: RENDER_DONE_PORT,
        reason:
          'Render: only subtitle files to write: extracted them, the video is kept as it is \u2192 Done',
      });
    }
    // The video is the original: its size is the result's.
    if (job.dryRun) return this.endTestEncode(job, ctl, p, p.fp.sizeBytes);
    if (!p.writes) return this.core.keepOriginal(job, ctl, p, NEVER_WRITES, [], p.fp.sizeBytes);
    await this.core.waitWhilePaused(ctl);
    this.core.stopIfAborted(ctl);
    // What an Approval step parks is the extracted files, not a copy of the video.
    return this.runFinish(job, ctl, p, await extractedBytes(this.core, p), 0, null);
  }

  /**
   * The finish steps from `actions[from]` on. `measured`: the encoded output's size, or for a job
   * that only writes subtitle files the extracted files' (what an Approval step parks); the
   * video's size is then the original's. `resumed`: that step is an Approval whose result
   * was parked before a restart, picked up again with its expiry.
   */
  private async runFinish(
    job: JobRow,
    ctl: JobControl,
    p: Prepared,
    measured: number,
    from: number,
    resumed: { expiresAt: string } | null,
  ): Promise<End> {
    let afterBytes = p.sidecarsOnly ? p.fp.sizeBytes : measured;
    const state: Written = {
      afterBytes,
      replacedTo: null,
      dest: null,
      mode: 'replaced',
      // A gate before a parked Approval may have written the track changes already (a resume).
      note: p.trackChanges?.reason ?? null,
      lateCancel: false,
      problems: [],
    };
    const { problems } = state;
    const markWritten = () => {
      p.written = state;
      ctl.markWritten?.();
    };
    const wrote = () => p.written !== null;
    /** The highest finish phase a plugin step already ran in (-1: none). */
    let lastPluginRank = -1;
    /** The outputs the plugin steps with outputs took; a step behind another one is passed over. */
    const branches = new BranchRun();
    for (const [actionIndex, action] of p.actions.entries()) {
      if (actionIndex < from || !branches.runs(action)) continue;
      if (wrote() && ctl.signal.aborted && ctl.stopReason() === 'shutdown') {
        problems.push(stoppedBefore(ctl));
        break;
      }
      const at = actionNode(action);
      p.runningNode = at;
      // Each finish step is current while it works, as the node its failure is traced on.
      if (at !== null && !ctl.signal.aborted) ctl.setCurrentNode(at);
      /** A problem after the write, told on this step's node too. */
      const problem = (text: string): void => {
        problems.push(text);
        this.core.noteNode(job, at, 'problem', text);
      };
      let failure: Failure | null = null;
      try {
        if (action.kind === 'size-gate') {
          const gate = p.gates.find((g) => g.actionIndex === actionIndex);
          if (p.sidecarsOnly) {
            // Nothing was encoded: there is no size to measure, and the video stays as it is.
            if (gate) {
              traceGateSidecarsOnly(this.core, job, ctl, gate.nodeId, action.minSavingPercent);
            }
            continue;
          }
          if (p.trackChanges !== null) {
            // An earlier gate wrote only the track changes: there is no encode left to measure.
            if (gate)
              traceGateAfterTrackChanges(this.core, job, ctl, gate, action.minSavingPercent);
            continue;
          }
          const saving = savingPercent(p.fp.sizeBytes, afterBytes);
          if (saving < action.minSavingPercent) {
            const why = `saved only ${saving.toFixed(1)}%, below ${action.minSavingPercent}%`;
            if (!wrote()) {
              const g = { saving, minSavingPercent: action.minSavingPercent };
              let kept: { note: string } | null = null;
              if (action.belowMinimum === 'write-track-changes') {
                const t = await writeTrackChanges(this.core, job, ctl, p, why);
                if (t.kind === 'end') return t.end;
                job = t.job;
                if (t.kind === 'written') {
                  afterBytes = t.afterBytes;
                  state.afterBytes = afterBytes;
                  state.note = trackChangesReason(why);
                  if (gate) traceTrackChanges(this.core, job, ctl, gate, g);
                  continue;
                }
                kept = t;
                // Told on the gate: its track changes were not written.
                for (const w of t.warnings) this.core.warnNode(job, p, at, w);
              }
              const extra = await takeElse(this.core, job, ctl, p, gate, {
                ...g,
                afterBytes,
                why,
                ...(kept ? { note: kept.note } : {}),
              });
              return this.core.keepOriginal(job, ctl, p, why, extra, afterBytes);
            }
            problem(`size gate after a write: ${why}`);
          } else if (gate) {
            traceGatePass(this.core, job, ctl, gate, saving, action.minSavingPercent);
          }
        } else if (action.kind === 'quality-gate') {
          if (wrote()) {
            // Validation (FINISH_ORDER) puts a gate before the write; checked again here.
            problem('quality gate after a write: the result was already written');
            continue;
          }
          const gate = p.gates.find((g) => g.actionIndex === actionIndex);
          const d = await decideQualityGate(this.core, job, ctl, p, action, gate);
          if (d.kind === 'fail') {
            failure = d.retry ? retryable('verify', d.why) : final('verify', d.why);
          } else if (d.kind === 'else') {
            const extra = await takeQualityElse(this.core, job, ctl, p, gate, d.why, afterBytes);
            return this.core.keepOriginal(job, ctl, p, d.why, extra, afterBytes);
          }
        } else if (action.kind === 'approval') {
          if (wrote()) {
            // Validation (FINISH_ORDER) puts a gate before the write; checked again here.
            problem('approval after a write: the result was already written');
            continue;
          }
          const gate = p.gates.find((g) => g.actionIndex === actionIndex);
          const parked = p.sidecarsOnly ? measured : afterBytes;
          const answer = await awaitApproval(this.core, job, ctl, p, action, gate, parked, {
            actionIndex,
            resumed: actionIndex === from ? resumed : null,
          });
          if (answer.kind === 'end') return answer.end;
          job = answer.job;
        } else if (action.kind === 'replace' && p.sidecarsOnly) {
          // Only subtitle files to write: they go next to the original, which is not replaced.
          const r = await writeBesideOriginal(this.core, job, ctl, p, action.recycleFolder);
          if (r.kind === 'requeue') {
            if (!wrote()) return r;
            failure = final('source_changed', 'file changed during processing');
          } else if (r.kind === 'failure') {
            failure = r.failure;
          } else {
            state.dest = p.realPath;
            state.mode = 'kept';
            state.note = sidecarsOnlyNote(r.written, 'kept');
            markWritten();
            for (const text of r.problems) problem(text);
            // No afterReplace hook: nothing was replaced (onJobDone still runs).
          }
        } else if (action.kind === 'replace') {
          // Subtitle files are copied beside the original first: a copy that fails writes nothing.
          const staging = wrote() ? { staged: [] } : await stageBeforeReplace(this.core, job, p);
          if ('end' in staging) return staging.end;
          const { staged } = staging;
          const r = await replace(this.core, job, ctl, p, action.recycleFolder);
          if (r.kind !== 'done') await dropBeforeReplace(this.core, staged);
          if (r.kind === 'requeue') {
            if (!wrote()) return r;
            failure = final('source_changed', 'file changed during processing');
          } else if (r.kind === 'failure') {
            failure = r.failure;
          } else {
            job = r.job;
            state.replacedTo = r.replacedTo;
            state.dest = p.realPath;
            state.mode = 'replaced';
            state.lateCancel ||= r.lateCancel;
            if (r.problem) problem(r.problem);
            markWritten();
            for (const text of await recycleSidecarsAfterReplace(this.core, job, p, r))
              problem(text);
            for (const text of await installAfterReplace(this.core, job, p, staged, r))
              problem(text);
            await afterReplace(this.core, job, ctl, p, state);
          }
        } else if (action.kind === 'move-copy') {
          failure = await moveCopy(this.core, job, ctl, p, action, state);
          if (failure === null) {
            markWritten();
            if (state.dest !== null) {
              const w = await writeAfterMoveCopy(this.core, job, p, state.dest);
              for (const text of w.problems) problem(text);
              if (p.sidecarsOnly && (state.mode === 'moved' || state.mode === 'copied')) {
                state.note = sidecarsOnlyNote(w.written, state.mode);
              }
            }
            await afterReplace(this.core, job, ctl, p, state);
          }
        } else if (action.kind === 'notify') {
          await notify(this.core, job, p, action, afterBytes, state.replacedTo);
        } else if (action.kind === 'plugin') {
          if (!('phase' in action)) {
            problems.push('a finish node that is not a plugin returned a plugin action');
          } else if (finishPhaseRank(action.phase) < lastPluginRank) {
            // Validation (FINISH_ORDER) forbids this; checked again so it is never silent.
            problem(
              `${action.description}: skipped, its phase ${action.phase} is earlier than a phase that already ran`,
            );
            branches.took(this.core, job, ctl, p, action, null);
          } else if (!wrote()) {
            // Unreachable: prepare ends such jobs kept_original, and validation orders them after
            // the write.
            return fail(final('internal', 'plugin finish step before a write'));
          } else {
            lastPluginRank = finishPhaseRank(action.phase);
            const answer = await pluginStep(this.core, job, ctl, p, action, state);
            if (!answer) {
              problems.push(stoppedBefore(ctl));
              break;
            }
            branches.took(this.core, job, ctl, p, action, answer.port);
          }
        }
      } catch (err) {
        if (!(err instanceof Stop) || !wrote()) throw err;
        problems.push(stoppedBefore(ctl));
        break;
      }
      if (failure !== null) {
        if (!wrote()) return fail(failure);
        problem(failure.reason);
      }
    }
    p.runningNode = null;
    if (p.written === null) {
      // Unreachable: a path without replace or move-copy ends before the finish actions.
      return this.core.keepOriginal(job, ctl, p, NEVER_WRITES, [], afterBytes);
    }
    await finishWritten(this.core, job, ctl, p, p.written);
    return SETTLED;
  }

  /**
   * Ends a test-encode dry run after verify and measuring: the size gates before the first write
   * decide on the measured size, the quality gates on the output's score (the first failing one
   * keeps the original, with its own numbers); the first replace or move-copy (or the end of the list) means it would replace. No step that
   * writes, notifies or calls a plugin runs.
   */
  private async endTestEncode(
    job: JobRow,
    ctl: JobControl,
    p: Prepared,
    afterBytes: number,
  ): Promise<End> {
    /** Set once a gate would write the track changes only: what a real run would do. */
    let tracks: string | null = null;
    for (const [actionIndex, action] of p.actions.entries()) {
      if (action.kind === 'replace' || action.kind === 'move-copy') break;
      if (action.kind === 'quality-gate') {
        // Scored on the test encode's own output, as a real run would score its result.
        const gate = p.gates.find((g) => g.actionIndex === actionIndex);
        const d = await decideQualityGate(this.core, job, ctl, p, action, gate);
        if (d.kind === 'fail')
          return fail(d.retry ? retryable('verify', d.why) : final('verify', d.why));
        if (d.kind === 'else') {
          return this.concludeTestEncode(job, ctl, p, 'kept_original', d.why, afterBytes);
        }
        continue;
      }
      if (action.kind !== 'size-gate') continue;
      const saving = savingPercent(p.fp.sizeBytes, afterBytes);
      const min = action.minSavingPercent;
      const gate = p.gates.find((g) => g.actionIndex === actionIndex);
      if (p.sidecarsOnly) {
        if (gate) traceGateSidecarsOnly(this.core, job, ctl, gate.nodeId, min);
        continue;
      }
      if (tracks !== null) {
        if (gate) traceGateAfterTrackChanges(this.core, job, ctl, gate, min);
        continue;
      }
      if (saving < min) {
        const why = `saved only ${saving.toFixed(1)}%, below ${min}%`;
        // The test encode does not render the track changes: it says a real run would.
        const tc =
          action.belowMinimum === 'write-track-changes'
            ? trackChangesFor(p.asBuilt, p.probe)
            : null;
        if (tc !== null) {
          tracks = `${why} \u2192 would write track changes without re-encoding`;
          if (gate) traceTrackChanges(this.core, job, ctl, gate, { saving, minSavingPercent: min });
          continue;
        }
        recordElseBranch(this.core, job, ctl, p, gate, {
          saving,
          minSavingPercent: min,
          ...(action.belowMinimum === 'write-track-changes'
            ? { note: 'nothing but the video would change' }
            : {}),
        });
        return this.concludeTestEncode(job, ctl, p, 'kept_original', why, afterBytes);
      }
      if (gate) traceGatePass(this.core, job, ctl, gate, saving, min);
    }
    if (!p.writes) {
      return this.concludeTestEncode(job, ctl, p, 'kept_original', NEVER_WRITES, afterBytes);
    }
    return this.concludeTestEncode(job, ctl, p, 'dry_run', tracks, afterBytes);
  }

  /**
   * Records a test-encode's outcome with the measured size. The verified output is kept first
   * (moved out of the temp dir), then the temp dir goes.
   */
  private async concludeTestEncode(
    job: JobRow,
    ctl: JobControl,
    p: Prepared,
    state: 'dry_run' | 'kept_original',
    reason: string | null,
    afterBytes: number,
  ): Promise<End> {
    // A job that only writes subtitle files has no output to keep: the video is the original.
    if (!p.sidecarsOnly) {
      await this.core.deps.testOutputs?.keep(job.id, p.outputPath, p.model.container);
    }
    await this.core.removeTemp(job.id);
    this.core.finish(
      job,
      ctl,
      state,
      { reason, warnings: p.warnings },
      { ...resultOf(p), afterBytes },
    );
    return SETTLED;
  }

  private async cancelled(job: JobRow, ctl: JobControl, p: Prepared): Promise<void> {
    traceStopped(this.core, job, ctl, p, `${TRACE_CANCELED} the job was canceled during this step`);
    await this.core.removeTemp(job.id);
    this.core.finish(job, ctl, 'cancelled', { warnings: p.warnings }, resultOf(p));
  }
}

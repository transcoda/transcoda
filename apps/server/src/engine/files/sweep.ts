import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { type JobState, RENDER_TYPE, RUNNING_JOB_STATES } from '@transcoda/shared';
import type { Database } from '../../db/open.ts';
import {
  appendTrace,
  deleteApproval,
  findApprovalResume,
  findJob,
  hasReplaceJournal,
  type JobRow,
  jobsInStates,
  jobsWithReplaceJournal,
  jobsWithRestoreJournal,
  listApprovals,
  listTrace,
  nextTraceSeq,
  type ReplaceJournal,
  updateJob,
} from '../../db/repos/jobs/jobs.ts';
import { deleteRecycled, listRecycled } from '../../db/repos/recycled.ts';
import { findVersion } from '../../db/repos/workflows.ts';
import {
  ClobberRefused,
  errorCode,
  type FsOps,
  renameNoClobber,
  syncDir,
  syncDirs,
} from '../../platform/fs-ops.ts';
import type { Logger } from '../../platform/logger.ts';
import { sameFingerprint } from './fingerprint.ts';
import { recordRecycledRow } from './recycle.ts';
import { fingerprintFromStats } from './replace.ts';
import { rollBackRestore } from './restore.ts';
import { TEST_OUTPUT_DIR } from './test-outputs.ts';

export interface SweepResult {
  /** The replacement is installed; the job stays `replacing` with intent `cleaning` for the engine to finish. */
  completed: string[];
  /** The original was moved back to its path; the job failed (not requeued). */
  rolledBack: string[];
  /** Requeued once (or failed on the second interruption). */
  interrupted: string[];
  /**
   * The original never moved and the job had already ended (failed, cancelled, requeued by the
   * pipeline): tmp removed, journal cleared, state kept — never requeued by the sweep.
   */
  cleared: string[];
  /**
   * Left for the user: two copies, a missing original, a recovery that failed, an unreachable
   * library or an older version's `.orig` replace (the last three keep their journal and are
   * looked at again on the next start).
   */
  conflicts: string[];
  /** Restores a crash cut short whose moves were all undone (the job stays `done`). */
  restoresRolledBack: string[];
  /**
   * Results still waiting for approval: their row and temp dir are kept, the job stays where it
   * was, and the engine picks it up again (`Pipeline.resume`).
   */
  parked: string[];
  /** Entries removed from the transcode dir plus stray library tmp files. */
  tempRemoved: number;
}

export interface SweepDeps {
  fs: FsOps;
  transcodeDir: string;
  libraryRoots: string[];
  now(): Date;
  log: Logger;
  /** SIGKILLs the process group named in a leftover `ffmpeg.pid` (default {@link killStaleFfmpeg}). */
  killStaleGroup?: (pidFile: string) => Promise<void>;
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const STRAY_TMP = /^\.transcoda-(.+)\.tmp$/;

/**
 * Requeues an interrupted job once: `queued` with `requeues + 1` while `requeues < 1` (not paused, no GPU,
 * no finished time), else `failed`; both with `reason`, no lane and no progress. `attempt` is
 * unchanged. Refused (throws) while the job has a replace journal: the sweep settles that first.
 */
export function requeueOnce(db: Database, job: JobRow, reason: string, now: Date): JobRow {
  if (hasReplaceJournal(db, job.id)) {
    throw new Error(`job ${job.id} has a replace in flight; the startup sweep settles it first`);
  }
  const row =
    job.requeues < 1
      ? updateJob(
          db,
          job.id,
          {
            state: 'queued',
            requeues: job.requeues + 1,
            reason,
            lane: null,
            progress: null,
            encodedOn: null,
            paused: false,
            finishedAt: null,
          },
          now,
        )
      : updateJob(
          db,
          job.id,
          { state: 'failed', reason, failureCode: 'interrupted', lane: null, progress: null },
          now,
        );
  if (row === null) throw new Error(`job ${job.id} vanished`);
  return row;
}

/** The states in which a job is at its Render's work: encoding, then verifying the output. */
const RENDERING: ReadonlySet<JobState> = new Set(['encoding', 'verifying']);

/**
 * A job the sweep failed as interrupted (`job` as it was found) while it encoded or verified: the
 * Render on its walk gets a `failed:` trace entry, as when a running job fails, so that node reads
 * failed instead of done and the steps after it did not run. A requeued job is left alone: it
 * walks again. A Render that already finished in this attempt is left alone too. Nothing is
 * written when the walk or the workflow version cannot be read.
 */
export function traceInterrupted(db: Database, job: JobRow, now: Date): void {
  if (!RENDERING.has(job.state) || job.walkPath === null) return;
  const stored = findVersion(db, job.workflowId, job.workflowVersion);
  if (!stored?.ok) return;
  const { graph } = stored.row;
  const render = job.walkPath.find(
    (s) =>
      s.workflowPath.length === 0 &&
      graph.nodes.some((n) => n.id === s.nodeId && n.type === RENDER_TYPE && n.bypassed !== true),
  );
  if (!render) return;
  // The Render already finished in this attempt (Done or Damaged): the stop came after its work,
  // in a step behind it (a size gate's No branch keeps the job in verifying), not during it.
  const finished = listTrace(db, job.id).some(
    (e) =>
      e.attempt === job.attempt &&
      e.nodeId === render.nodeId &&
      e.workflowPath.length === 0 &&
      e.phase === 'finish',
  );
  if (finished) return;
  const at = now.toISOString();
  appendTrace(db, job.id, {
    seq: nextTraceSeq(db, job.id),
    attempt: job.attempt,
    nodeId: render.nodeId,
    workflowPath: [],
    phase: 'finish',
    source: 'core',
    port: null,
    reason: 'failed: interrupted, the server stopped during this step',
    findings: {},
    startedAt: at,
    endedAt: at,
  });
}

const execFileAsync = promisify(execFile);

/** The running process's command name, or null when no such process exists. */
async function processName(pid: number): Promise<string | null> {
  if (process.platform === 'linux') {
    try {
      return (await readFile(`/proc/${pid}/comm`, 'utf8')).trim();
    } catch {
      return null;
    }
  }
  try {
    const { stdout } = await execFileAsync('ps', ['-o', 'comm=', '-p', String(pid)]);
    const name = stdout.trim();
    return name === '' ? null : name;
  } catch {
    return null; // ps exits 1 when the pid does not exist
  }
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return errorCode(err) === 'EPERM';
  }
};

/**
 * SIGKILLs the process group named in a leftover `ffmpeg.pid`, but only when that pid is alive and
 * is an ffmpeg (a pid from before a restart may have been reused by anything else), then waits up
 * to 2 s for it to go. Never throws.
 *
 * Pid namespaces: in the container the server has its own pid namespace, so a stale pid can only
 * name a process of this container. Run outside a container (or with a shared pid namespace), a
 * reused pid that happens to be another program's ffmpeg group leader (Jellyfin, Plex) would be
 * killed; accepted, since only a crash leaves a pid file and the name check rules out the rest.
 */
export async function killStaleFfmpeg(pidFile: string, log: Logger): Promise<void> {
  let text: string;
  try {
    text = (await readFile(pidFile, 'utf8')).trim();
  } catch (err) {
    if (errorCode(err) !== 'ENOENT') {
      log.warn({ msg: 'could not read a stale ffmpeg.pid', path: pidFile, code: errorCode(err) });
    }
    return;
  }
  const pid = Number(text);
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) {
    log.warn({ msg: 'ignoring a malformed ffmpeg.pid', path: pidFile });
    return;
  }
  const name = await processName(pid);
  if (name === null) return;
  if (!/ffmpeg/i.test(basename(name))) {
    log.warn({ msg: 'stale ffmpeg.pid names a process that is not ffmpeg; not killed', pid, name });
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch (err) {
    if (errorCode(err) !== 'ESRCH') {
      log.warn({ msg: 'could not kill a stale ffmpeg group', pid, code: errorCode(err) });
    }
    return;
  }
  log.warn({ msg: 'killed a leftover ffmpeg process group', pid });
  for (let i = 0; i < 40 && alive(pid); i += 1) await new Promise((r) => setTimeout(r, 50));
}

/**
 * Startup recovery, before anything runs:
 * 1. SIGKILL ffmpeg groups left in the transcode dir (`<job>/ffmpeg.pid`).
 * 2. Every job with a replace journal is settled from what is on disk (original O, tmp T, copy C).
 * 3. Jobs whose result waits for approval keep it when it is still there (`parked`); otherwise
 *    they fail (`interrupted`). Other running jobs without a journal are requeued once
 *    (`interrupted`).
 * 4. Everything under the transcode dir but the parked jobs' dirs is removed, and
 *    `.transcoda-<job>.tmp` files in the library roots whose job had no journal. Nothing else is
 *    ever touched.
 */
export async function startupSweep(db: Database, deps: SweepDeps): Promise<SweepResult> {
  const { fs, log } = deps;
  const now = deps.now();
  const result: SweepResult = {
    completed: [],
    rolledBack: [],
    interrupted: [],
    cleared: [],
    conflicts: [],
    restoresRolledBack: [],
    parked: [],
    tempRemoved: 0,
  };
  const killStale = deps.killStaleGroup ?? ((p: string) => killStaleFfmpeg(p, log));

  // 1. Leftover ffmpeg first: nothing else may be touched while one could still be writing.
  // Kept test-encode outputs are not temp: their own store sweeps them.
  const tempEntries = (
    (await fs.exists(deps.transcodeDir)) ? await fs.readdir(deps.transcodeDir) : []
  ).filter((e) => e.name !== TEST_OUTPUT_DIR);
  for (const e of tempEntries) {
    if (e.isDirectory()) await killStale(join(deps.transcodeDir, e.name, 'ffmpeg.pid'));
  }

  // 2. Journaled replaces.
  const journaled = jobsWithReplaceJournal(db);
  const journaledIds = new Set(journaled.map((j) => j.id));
  for (const job of journaled) {
    const j = job.replaceJournal as ReplaceJournal;
    result[await settleOne(db, deps, job, j, now, true)].push(job.id);
  }

  // 2b. Interrupted restores: rolled back from the disk; the job's state is never changed. One that
  // can't be rolled back (or an unreachable library) keeps its journal for the next start.
  for (const job of jobsWithRestoreJournal(db)) {
    journaledIds.add(job.id);
    let outcome: 'rolled-back' | 'conflict';
    try {
      outcome = (await rollBackRestore({ db, fs, now: deps.now, log }, job)).outcome;
    } catch (err) {
      log.error({ msg: 'could not roll back a restore', job: job.id, error: message(err) });
      outcome = 'conflict';
    }
    (outcome === 'rolled-back' ? result.restoresRolledBack : result.conflicts).push(job.id);
  }

  // 2c. Results waiting for approval: kept with their temp dir while the parked output is there
  // as it was parked; otherwise the job fails and the rest goes with the temp dir below. The
  // original was never touched either way.
  await settleParkedApprovals(db, deps, now, result);
  const parked = new Set(result.parked);

  // 3. Interrupted running jobs.
  for (const job of jobsInStates(db, [...RUNNING_JOB_STATES])) {
    if (job.replaceJournal !== null || parked.has(job.id)) continue;
    const row = requeueOnce(db, job, 'interrupted', now);
    if (row.state === 'failed') traceInterrupted(db, job, now);
    result.interrupted.push(job.id);
  }

  // 4. Temp: the whole transcode dir's contents, and stray tmp files in the library roots.
  for (const e of tempEntries) {
    if (parked.has(e.name)) continue;
    await fs.rm(join(deps.transcodeDir, e.name), { recursive: true });
    result.tempRemoved += 1;
  }
  // A tmp is never stray while its job had or still has a journal (an unreachable library keeps it).
  for (const j of jobsWithReplaceJournal(db)) journaledIds.add(j.id);
  for (const j of jobsWithRestoreJournal(db)) journaledIds.add(j.id);
  for (const root of deps.libraryRoots) {
    let reachable: boolean;
    try {
      reachable = await fs.exists(root);
    } catch {
      reachable = false;
    }
    if (!reachable) {
      log.warn({
        msg: 'library root unavailable; its stray tmp files are left for the next start',
        path: root,
      });
      continue;
    }
    result.tempRemoved += await removeStrayTmp(fs, root, journaledIds, log);
  }
  if (Object.values(result).some((v) => (Array.isArray(v) ? v.length > 0 : v > 0))) {
    log.info({
      msg: 'startup sweep',
      completed: result.completed.length,
      rolledBack: result.rolledBack.length,
      interrupted: result.interrupted.length,
      conflicts: result.conflicts.length,
      restoresRolledBack: result.restoresRolledBack.length,
      parked: result.parked.length,
      tempRemoved: result.tempRemoved,
    });
  }
  return result;
}

/** The Approval's trace entry of a job whose parked result could not be kept across a restart. */
export const APPROVAL_RESTART_TRACE = 'the server restarted while waiting for approval';

/**
 * The reason of a job whose result waited for approval when the server stopped and could not be
 * picked up again; `why` says what was wrong (null: nothing more to say).
 */
export function approvalRestartReason(why: string | null): string {
  const what = why === null ? '' : ` and ${why}`;
  return `the server restarted while the result waited for approval${what}; the result was discarded and the original is untouched`;
}

/**
 * The parked output of `jobId` is there as it was parked: the snapshot names a file in the job's
 * own temp dir, a regular file (no symlink) of `afterBytes`. Else why not.
 */
async function parkedOutputProblem(
  db: Database,
  fs: FsOps,
  transcodeDir: string,
  jobId: string,
  afterBytes: number,
): Promise<string | null> {
  const resume = findApprovalResume(db, jobId);
  if (resume === null) return 'nothing was kept to pick it up again';
  const output = resume.outputPath;
  const dir = join(transcodeDir, jobId);
  if (typeof output !== 'string' || dirname(output) !== dir) {
    return 'what was kept of it cannot be read';
  }
  let size: number;
  try {
    const st = await fs.lstat(output);
    if (!st.isFile()) return 'the parked result is not a file';
    size = st.size;
  } catch (err) {
    if (errorCode(err) === 'ENOENT') return 'the parked result is missing';
    return `the parked result cannot be read: ${message(err)}`;
  }
  return size === afterBytes ? null : 'the parked result changed size';
}

/**
 * Every parked approval row: a running job whose parked output is still there keeps its row and
 * its temp dir (`parked`); the engine picks it up again. Any other running one fails as
 * interrupted (never requeued: an encode again would park the same question again unasked), with
 * the Approval node's trace saying why, and its row goes. A row whose job ended meanwhile is only
 * dropped.
 */
async function settleParkedApprovals(
  db: Database,
  deps: SweepDeps,
  now: Date,
  result: SweepResult,
): Promise<void> {
  for (const row of listApprovals(db)) {
    const job = findJob(db, row.jobId);
    if (!job || !RUNNING_JOB_STATES.includes(job.state) || job.replaceJournal !== null) {
      deleteApproval(db, row.jobId);
      continue;
    }
    const why = await parkedOutputProblem(db, deps.fs, deps.transcodeDir, job.id, row.afterBytes);
    if (why === null) {
      result.parked.push(job.id);
      continue;
    }
    deps.log.warn({ msg: 'parked result not kept across the restart', job: job.id, why });
    deleteApproval(db, row.jobId);
    updateJob(
      db,
      job.id,
      {
        state: 'failed',
        reason: approvalRestartReason(why),
        failureCode: 'interrupted',
        lane: null,
        progress: null,
      },
      now,
    );
    const at = now.toISOString();
    appendTrace(db, job.id, {
      seq: nextTraceSeq(db, job.id),
      attempt: job.attempt,
      nodeId: row.nodeId,
      workflowPath: [],
      phase: 'finish',
      source: 'core',
      port: null,
      reason: `failed: ${APPROVAL_RESTART_TRACE}`,
      findings: {},
      startedAt: at,
      endedAt: at,
    });
    result.interrupted.push(job.id);
  }
}

type Bucket = 'completed' | 'rolledBack' | 'interrupted' | 'cleared' | 'conflicts';

/** The first of the paths a decision depends on that is not there (an unmounted share), or null. */
async function firstMissing(fs: FsOps, paths: string[]): Promise<string | null> {
  for (const p of paths) if (!(await fs.exists(p))) return p;
  return null;
}

type SettleDeps = Pick<SweepDeps, 'fs' | 'log'>;

/** settleJournal, where a throw keeps the journal and fails the job (settled again next start). */
async function settleOne(
  db: Database,
  deps: SettleDeps,
  job: JobRow,
  j: ReplaceJournal,
  now: Date,
  requeueRunning: boolean,
): Promise<Bucket> {
  try {
    return await settleJournal(db, deps, job, j, now, requeueRunning);
  } catch (err) {
    deps.log.error({ msg: 'replace recovery failed', job: job.id, error: message(err) });
    updateJob(
      db,
      job.id,
      {
        state: 'failed',
        reason: `replace recovery failed: ${message(err)}; the original is at ${j.originalPath} or ${j.copyPath}`,
        failureCode: 'replace',
        lane: null,
        progress: null,
      },
      now,
    );
    return 'conflicts';
  }
}

export type SettleOutcome = Bucket;

/**
 * Settles a replace that just failed past its `checking` step, at once and with the sweep's own
 * rules (what is on disk decides), instead of leaving it to the next start. A job whose original
 * never moved is `cleared` (never requeued here); `completed` leaves the job `replacing` at intent
 * `cleaning` for the caller to finish (clear the journal).
 */
export function settleReplaceNow(
  db: Database,
  deps: SettleDeps,
  job: JobRow,
  now: Date,
): Promise<SettleOutcome> {
  const j = job.replaceJournal;
  if (j === null) return Promise.resolve('cleared');
  return settleOne(db, deps, job, j, now, false);
}

/**
 * Decides one journaled job from the disk, not from the journal's step. With O, T and C for "the
 * original, the tmp and the copy exist": O without C requeues once (interrupted); O and C is a
 * conflict (two copies); T and C without O installs the tmp (completed); C alone restores the
 * original (rolled back, not requeued); neither O nor C fails (original missing). The checks
 * below refine this by size and fingerprint where a crash left an ambiguous state.
 */
async function settleJournal(
  db: Database,
  deps: SettleDeps,
  job: JobRow,
  j: ReplaceJournal,
  now: Date,
  requeueRunning: boolean,
): Promise<Bucket> {
  const { fs, log } = deps;
  if (j.recycling === false) return olderOrigReplace(db, deps, job, j, now);
  /** Keeps the journal: nothing is decided while the library cannot be seen. */
  const unavailable = (missing: string): Bucket => {
    log.warn({
      msg: 'library unavailable; replace left for the next start',
      job: job.id,
      path: missing,
    });
    updateJob(
      db,
      job.id,
      {
        state: 'failed',
        reason: `library root unavailable: ${missing}`,
        failureCode: 'replace',
        lane: null,
        progress: null,
      },
      now,
    );
    return 'conflicts';
  };
  // Absence only means something when the library is there: an unmounted share reads as empty.
  const missing = await firstMissing(fs, [j.libraryRoot, dirname(j.originalPath)]);
  if (missing !== null) return unavailable(missing);

  const O = await fs.exists(j.originalPath);
  let T = await fs.exists(j.tmpPath);
  let C = await fs.exists(j.copyPath);
  if (!O) {
    // The original moved (or is gone): its copy's folder must be reachable to tell which.
    const copyDirMissing = await firstMissing(fs, [dirname(j.copyPath)]);
    if (copyDirMissing !== null) return unavailable(copyDirMissing);
  }
  const sizeOf = async (p: string): Promise<number> => (await fs.stat(p)).size;
  const isOriginal = async (p: string): Promise<boolean> =>
    sameFingerprint(fingerprintFromStats(await fs.stat(p)), j.fingerprint);
  const sameFile = async (a: string, b: string): Promise<boolean> => {
    const [x, y] = [await fs.stat(a), await fs.stat(b)];
    return x.ino === y.ino && x.dev === y.dev;
  };

  // One file under two names (a crash inside renameNoClobber's link + unlink, or a rename replayed
  // after power loss): the second name is not a second copy. Drop it, keep the path.
  if (O && C && (await sameFile(j.originalPath, j.copyPath))) {
    await fs.unlink(j.copyPath);
    await syncDir(fs, dirname(j.copyPath), log);
    C = false;
  }
  if (O && T && (await sameFile(j.originalPath, j.tmpPath))) {
    await fs.unlink(j.tmpPath);
    await syncDir(fs, dirname(j.tmpPath), log);
    T = false;
  }

  const fail = (reason: string): void => {
    updateJob(
      db,
      job.id,
      {
        state: 'failed',
        reason,
        failureCode: 'replace',
        replaceJournal: null,
        lane: null,
        progress: null,
      },
      now,
    );
  };
  /** The replacement is at the original path: the engine finishes the `cleaning` step. */
  const completed = (): Bucket => {
    db.transaction(() => {
      // A row of an earlier job at this path is stale (C5): this job's original is there now.
      const recorded = listRecycled(db).some((r) => r.path === j.copyPath && r.jobId === job.id);
      if (C && !recorded) {
        recordRecycledRow(
          db,
          {
            path: j.copyPath,
            libraryId: job.libraryId,
            jobId: job.id,
            sizeBytes: j.fingerprint.sizeBytes,
            recycledAt: now.toISOString(),
            kind: 'original',
            originalPath: job.path,
          },
          log,
        );
      }
      updateJob(
        db,
        job.id,
        { state: 'replacing', replaceJournal: { ...j, step: 'cleaning' }, finishedAt: null },
        now,
      );
    })();
    return 'completed';
  };
  const installedAtO = async (): Promise<boolean> =>
    !T && (await sizeOf(j.originalPath)) === j.outputBytes && !(await isOriginal(j.originalPath));
  /** By the `installing_tmp` intent the original had certainly left its path. */
  const movedBefore = j.step === 'installing_tmp' || j.step === 'cleaning';

  if (O) {
    if (C) {
      // The copy is the original (same inode, size, mtime) and the path holds the replacement:
      // the install happened, only the cleaning intent was not recorded.
      if ((await isOriginal(j.copyPath)) && (await installedAtO())) return completed();
      fail(`replace left two copies: ${j.originalPath}, ${j.copyPath}`);
      return 'conflicts';
    }
    if (movedBefore) {
      // The recycled copy was pruned or deleted meanwhile: the replace finished.
      if (await installedAtO()) return completed();
      // The original is back although it had moved: an earlier sweep restored it, then crashed.
      if (await isOriginal(j.originalPath)) {
        if (T) await fs.unlink(j.tmpPath);
        // That sweep synced both directories already; only the path's directory is synced again.
        await finishRestore(db, deps, job, j, now, [dirname(j.originalPath)]);
        return 'rolledBack';
      }
    }
    if (T) await fs.unlink(j.tmpPath);
    // Only a job that was running when the server stopped is requeued; one the pipeline already
    // settled (failed, cancelled, requeued) keeps its state.
    const running = requeueRunning && RUNNING_JOB_STATES.includes(job.state);
    db.transaction(() => {
      deleteRecycled(db, j.copyPath);
      updateJob(db, job.id, { replaceJournal: null }, now);
      if (running) requeueOnce(db, job, 'interrupted', now);
    })();
    return running ? 'interrupted' : 'cleared';
  }
  if (T && C) {
    if ((await sizeOf(j.tmpPath)) === j.outputBytes) {
      await renameNoClobber(fs, j.tmpPath, j.originalPath);
      await syncDir(fs, dirname(j.originalPath), log);
      return completed();
    }
    // A tmp that is not the full replacement is never installed: restore the original instead.
    await restore(db, deps, job, j, now);
    await fs.unlink(j.tmpPath);
    return 'rolledBack';
  }
  if (C) {
    try {
      await renameNoClobber(fs, j.copyPath, j.originalPath);
    } catch (err) {
      // Only a taken path is a conflict; any other error keeps the journal for the next start.
      if (!(err instanceof ClobberRefused)) throw err;
      fail(`could not restore the original: ${message(err)}; the original is at ${j.copyPath}`);
      return 'conflicts';
    }
    await finishRestore(db, deps, job, j, now);
    return 'rolledBack';
  }
  deleteRecycled(db, j.copyPath);
  fail('original missing');
  return 'conflicts';
}

/**
 * A journal written before 2026-11-27 by a replace that kept the original as a `.orig` beside the
 * file instead of recycling it. Transcoda no longer settles those and never touches their files:
 * the job fails and says where the files may be. The journal stays (so the tmp is never taken for
 * a stray) until neither the `.orig` nor the tmp is left, which is how the user closes it.
 */
async function olderOrigReplace(
  db: Database,
  deps: SettleDeps,
  job: JobRow,
  j: ReplaceJournal,
  now: Date,
): Promise<Bucket> {
  const { fs } = deps;
  // Absence only means something when the library is there: an unmounted share reads as empty.
  const reachable = (await firstMissing(fs, [j.libraryRoot, dirname(j.originalPath)])) === null;
  const leftover = !reachable || (await fs.exists(j.copyPath)) || (await fs.exists(j.tmpPath));
  deps.log.warn({
    msg: 'replace from an older version that kept its original as .orig; left for the user',
    job: job.id,
    journalCleared: !leftover,
  });
  updateJob(
    db,
    job.id,
    {
      state: 'failed',
      reason:
        `replace was interrupted in an older version that kept the original as ${j.copyPath}, ` +
        `and Transcoda changed nothing: the original is at ${j.originalPath} or ${j.copyPath}, ` +
        `the replacement may be at ${j.tmpPath}. Keep the file you want at ${j.originalPath} ` +
        'and remove the other two',
      failureCode: 'replace',
      ...(leftover ? {} : { replaceJournal: null }),
      lane: null,
      progress: null,
    },
    now,
  );
  return 'conflicts';
}

async function restore(
  db: Database,
  deps: SettleDeps,
  job: JobRow,
  j: ReplaceJournal,
  now: Date,
): Promise<void> {
  await renameNoClobber(deps.fs, j.copyPath, j.originalPath);
  await finishRestore(db, deps, job, j, now);
}

async function finishRestore(
  db: Database,
  deps: SettleDeps,
  job: JobRow,
  j: ReplaceJournal,
  now: Date,
  // Both sides of the move: the restored name and the removed copy name.
  dirs = [dirname(j.originalPath), dirname(j.copyPath)],
): Promise<void> {
  await syncDirs(deps.fs, dirs, deps.log);
  db.transaction(() => {
    deleteRecycled(db, j.copyPath);
    updateJob(
      db,
      job.id,
      {
        state: 'failed',
        reason: 'interrupted; original restored',
        failureCode: 'interrupted',
        replaceJournal: null,
        lane: null,
        progress: null,
      },
      now,
    );
  })();
}

/** Removes `.transcoda-<job>.tmp` files under `root` whose job had no journal; returns the count. */
async function removeStrayTmp(
  fs: FsOps,
  root: string,
  journaled: Set<string>,
  log: Logger,
): Promise<number> {
  let removed = 0;
  const walk = async (dir: string): Promise<void> => {
    let entries: Awaited<ReturnType<FsOps['readdir']>>;
    try {
      entries = await fs.readdir(dir);
    } catch (err) {
      log.warn({ msg: 'sweep could not read a library folder', path: dir, code: errorCode(err) });
      return;
    }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        await walk(p);
        continue;
      }
      const m = STRAY_TMP.exec(e.name);
      if (!e.isFile() || m === null || journaled.has(m[1] as string)) continue;
      try {
        await fs.unlink(p);
        removed += 1;
      } catch (err) {
        log.warn({ msg: 'sweep could not remove a stray tmp', path: p, code: errorCode(err) });
      }
    }
  };
  await walk(root);
  return removed;
}

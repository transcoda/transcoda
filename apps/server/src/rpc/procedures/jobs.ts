import { basename } from 'node:path';
import type { Job, JobDetail, JobsQueueOutput } from '@transcoda/contract';
import type { Issue } from '@transcoda/shared';
import { ACTIVE_JOB_STATES, missingPermissionText } from '@transcoda/shared';
import type { Database } from '../../db/open.ts';
import { findJob, type JobListRow, jobsInStates } from '../../db/repos/jobs/jobs.ts';
import { findLibrary } from '../../db/repos/libraries.ts';
import { filePathsOf, resolveShowSelection } from '../../db/repos/library-files.ts';
import type { Answerer } from '../../engine/engine.ts';
import type { LibraryUnreachable, QueueResult } from '../../engine/queue/queue-service.ts';
import type { RunHoursHold } from '../../engine/queue/run-hours.ts';
import { recordAudit } from '../audit.ts';
import { type AuthContext, tokenIdOf } from '../context.ts';
import {
  os,
  requireAnyPermission,
  requireHumanPermission,
  requirePermission,
} from '../middleware.ts';
import { redactGraph } from '../redact.ts';

// Reads need `read`; queueing needs `jobs:create` (or `plan` for a dry run); pause, resume and
// cancel (one or all) need `jobs:manage`; approving or rejecting a waiting result needs
// `jobs:approve` (its own scope: an automation that manages jobs cannot answer its own approvals).

/** The list row as the API shows it (no replace journal, file id, walk path or requeue count). */
export function toJob(r: JobListRow & { heldByRunHours: RunHoursHold | null }): Job {
  const { posterPath, showPosterPath: _show, ...mediaFields } = r.media;
  return {
    id: r.id,
    runId: r.runId,
    state: r.state,
    paused: r.paused,
    lane: r.lane,
    attempt: r.attempt,
    encodedOn: r.encodedOn,
    failedGpus: r.failedGpus,
    priority: r.priority,
    dryRun: r.dryRun,
    testEncode: r.testEncode,
    media: { ...mediaFields, poster: posterPath !== null },
    fileName: r.fileName,
    filePath: r.path,
    libraryId: r.libraryId,
    libraryName: r.libraryName,
    workflowId: r.workflowId,
    workflowVersion: r.workflowVersion,
    workflowName: r.workflowName,
    progress: r.progress,
    queuedAt: r.queuedAt,
    startedAt: r.startedAt,
    finishedAt: r.finishedAt,
    reason: r.reason,
    result: r.result,
    problems: r.problems,
    estimatedBytes: r.estimatedBytes,
    planSummary: r.planSummary,
    dependsOnSize: r.dependsOnSize,
    heldByRunHours: r.heldByRunHours,
    heldForApprovalRoom:
      r.state === 'queued' && r.approvalRoomBytes !== null
        ? { needBytes: r.approvalRoomBytes }
        : null,
    approval: r.approval,
  };
}

/** What a queue route's `errors` offers; the file-selection routes have no NO_FEEDING_WORKFLOW. */
interface QueueErrors {
  FORBIDDEN(o: { message: string }): Error;
  PATH_REJECTED(o: { data: { path: string; reason: string } }): Error;
  NOT_FOUND(o?: { message: string }): Error;
  WORKFLOW_INVALID(o: { data: { issues: Issue[] } }): Error;
  NO_FEEDING_WORKFLOW?: () => Error;
}

/**
 * The permission rule of every queue route (they all pass `requireAnyPermission('jobs:create',
 * 'plan')` first): a real run needs `jobs:create`; a dry run `plan` may also make.
 */
function requireCreateUnlessDry(auth: AuthContext, dryRun: boolean, errors: QueueErrors): void {
  if (auth.kind === 'none' || dryRun || auth.permissions.includes('jobs:create')) return;
  throw errors.FORBIDDEN({
    message:
      auth.kind === 'token'
        ? 'A plan token can only queue dry runs'
        : missingPermissionText(['jobs:create']),
  });
}

/** Throws the API error for a queue result that queued nothing; `path` is what PATH_REJECTED names. */
function throwNotQueued(
  result: Exclude<QueueResult, { kind: 'queued' }>,
  path: string,
  errors: QueueErrors,
): never {
  switch (result.kind) {
    case 'path-rejected':
      throw errors.PATH_REJECTED({ data: { path, reason: result.reason } });
    case 'workflow-missing':
      throw errors.NOT_FOUND({ message: 'Workflow not found' });
    case 'version-missing':
      throw errors.NOT_FOUND({ message: 'Workflow version not found' });
    case 'workflow-invalid':
      throw errors.WORKFLOW_INVALID({ data: { issues: result.issues } });
    case 'no-feeding-workflow':
      if (errors.NO_FEEDING_WORKFLOW) throw errors.NO_FEEDING_WORKFLOW();
      throw new Error('a request with a workflow id found no feeding workflow');
  }
}

/** The answer to a queued run, as `jobs.queue` and `jobs.queueFiles` give it. */
function queuedOutput(result: Extract<QueueResult, { kind: 'queued' }>): JobsQueueOutput {
  return {
    runId: result.run.id,
    jobIds: result.jobs.map((j) => j.id),
    dryRun: result.run.dryRun,
    note: result.run.note,
    workflowVersion: result.run.workflowVersion,
    testEncode: result.run.testEncode,
  };
}

export const queue = os.jobs.queue
  .use(requireAnyPermission('jobs:create', 'plan'))
  .handler(async ({ context, input, errors }) => {
    const { auth } = context;
    requireCreateUnlessDry(auth, input.dryRun, errors);
    const result = await context.deps.engine.queue.queue({
      path: input.path,
      ...(input.workflowId !== undefined ? { workflowId: input.workflowId } : {}),
      dryRun: input.dryRun,
      ...(input.workflowVersion !== undefined ? { workflowVersion: input.workflowVersion } : {}),
      force: input.force,
      fileOnly: input.fileOnly,
      priority: input.priority,
      // A dry run test-encodes one file unless asked otherwise; a real run never does.
      testEncode: input.dryRun ? (input.testEncode ?? 'if-single-file') : false,
      createdBy: auth.user.id,
      createdByTokenId: tokenIdOf(auth),
    });
    if (result.kind !== 'queued') return throwNotQueued(result, input.path, errors);
    return queuedOutput(result);
  });

/**
 * The library root and paths of a file selection. An unknown or deleted library is NOT_FOUND (as
 * on `libraries.*`). Ids and a show take only this library's files; a show key that does not
 * parse, or names no show with files here, is NOT_FOUND (as `libraries.files` treats it), and so
 * is a selection with nothing left. `notFound` counts ids that are no file of the library.
 */
function selectedPaths(
  context: { deps: { db: Database } },
  input: {
    libraryId: string;
    fileIds?: string[] | undefined;
    paths?: string[] | undefined;
    show?: string | undefined;
    season?: string | undefined;
  },
  errors: QueueErrors,
): { root: string; paths: string[]; notFound: number } {
  const { db } = context.deps;
  const library = findLibrary(db, input.libraryId);
  if (!library || library.deletedAt !== null) throw errors.NOT_FOUND();
  const root = library.path;
  if (input.paths !== undefined) return { root, paths: input.paths, notFound: 0 };
  let picked: { paths: string[]; notFound: number };
  if (input.fileIds !== undefined) {
    picked = filePathsOf(db, input.libraryId, { fileIds: input.fileIds });
  } else {
    const sel =
      input.show === undefined
        ? null
        : resolveShowSelection(db, input.libraryId, input.show, input.season);
    if (sel === null) throw errors.NOT_FOUND();
    picked = filePathsOf(db, input.libraryId, sel);
  }
  if (picked.paths.length === 0) throw errors.NOT_FOUND();
  return { root, ...picked };
}

/**
 * Why the engine refused a selection, in the routes' words: the library or every file gone by
 * now is NOT_FOUND; a library whose folder can't be reached is LIBRARY_UNREACHABLE; a path outside the root or too many files is PATH_REJECTED with a real path
 * (the offending one, else the library root), never the library id.
 */
function throwSelectionRefused(
  result: Exclude<QueueResult, { kind: 'queued' }> | LibraryUnreachable,
  root: string,
  errors: QueueErrors & {
    LIBRARY_UNREACHABLE(o: { data: { path: string } }): Error;
  },
): never {
  if (result.kind === 'library-unreachable') {
    throw errors.LIBRARY_UNREACHABLE({ data: { path: result.path } });
  }
  if (result.kind === 'path-rejected') {
    if (result.reason === 'not found') throw errors.NOT_FOUND();
    throw errors.PATH_REJECTED({ data: { path: result.path ?? root, reason: result.reason } });
  }
  return throwNotQueued(result, root, errors);
}

export const queueFiles = os.jobs.queueFiles
  .use(requireAnyPermission('jobs:create', 'plan'))
  .handler(async ({ context, input, errors }) => {
    const { auth } = context;
    requireCreateUnlessDry(auth, input.dryRun, errors);
    const { root, paths } = selectedPaths(context, input, errors);
    const result = await context.deps.engine.queue.queueFiles({
      libraryId: input.libraryId,
      paths,
      workflowId: input.workflowId,
      dryRun: input.dryRun,
      force: input.force,
      priority: input.priority,
      start: input.start,
      createdBy: auth.user.id,
      createdByTokenId: tokenIdOf(auth),
    });
    if (result.kind !== 'queued') return throwSelectionRefused(result, root, errors);
    return queuedOutput(result);
  });

export const queueFilesPreview = os.jobs.queueFilesPreview
  .use(requireAnyPermission('jobs:create', 'plan'))
  .handler(async ({ context, input, errors }) => {
    requireCreateUnlessDry(context.auth, input.dryRun, errors);
    const { root, paths, notFound } = selectedPaths(context, input, errors);
    const result = await context.deps.engine.queue.previewFiles({
      libraryId: input.libraryId,
      paths,
      workflowId: input.workflowId,
      dryRun: input.dryRun,
    });
    if (result.kind !== 'preview') return throwSelectionRefused(result, root, errors);
    const { kind: _kind, ...counts } = result;
    return { ...counts, notFound };
  });

export const list = os.jobs.list.use(requirePermission('read')).handler(({ context, input }) => {
  const {
    jobs,
    counts,
    problemCount,
    dependsOnSizeCount,
    awaitingApprovalCount,
    sidecarsOnlyCount,
  } = context.deps.engine.listJobs({
    limit: input.limit,
    ...(input.runId !== undefined ? { runId: input.runId } : {}),
    ...(input.libraryId !== undefined ? { libraryId: input.libraryId } : {}),
    ...(input.state !== undefined ? { states: [input.state].flat() } : {}),
    ...(input.before !== undefined ? { before: input.before } : {}),
    ...(input.problems === true ? { problems: true as const } : {}),
    ...(input.dependsOnSize === true ? { dependsOnSize: true as const } : {}),
    ...(input.awaitingApproval === true ? { awaitingApproval: true as const } : {}),
    ...(input.dryRun !== undefined ? { dryRun: input.dryRun } : {}),
    ...(input.sidecarsOnly !== undefined ? { sidecarsOnly: input.sidecarsOnly } : {}),
  });
  return {
    jobs: jobs.map(toJob),
    counts,
    problemCount,
    dependsOnSizeCount,
    awaitingApprovalCount,
    sidecarsOnlyCount,
  };
});

export const stats = os.jobs.stats
  .use(requirePermission('read'))
  .handler(({ context, input }) => context.deps.engine.jobStats(input.since));

export const history = os.jobs.history
  .use(requirePermission('read'))
  .handler(({ context }) => context.deps.engine.jobHistory());

export const get = os.jobs.get
  .use(requirePermission('read'))
  .handler(({ context, input, errors }): JobDetail => {
    const detail = context.deps.engine.jobDetail(input.id);
    if (!detail) throw errors.NOT_FOUND();
    const { result } = detail;
    return {
      ...toJob(detail.job),
      trace: detail.trace,
      result: result && {
        outcome: result.outcome,
        beforeBytes: result.beforeBytes,
        afterBytes: result.afterBytes,
        estimatedBytes: result.estimatedBytes,
        command: result.command,
        replacedTo: result.replacedTo,
        warnings: result.warnings,
        problems: result.problems,
        nodeProblems: result.nodeProblems ?? [],
        sourceDamaged: result.sourceDamaged,
        sidecarsOnly: result.plan?.sidecarsOnly === true,
      },
      probe: detail.probe,
      outputProbe: detail.outputProbe,
      graph: detail.graph && redactGraph(detail.graph),
      plan: detail.plan,
      path: detail.path,
      testOutput: detail.testOutput && {
        keptUntil: detail.testOutput.keptUntil,
        sizeBytes: detail.testOutput.sizeBytes,
        container: detail.testOutput.container,
      },
      testOutputNote: detail.testOutputNote,
      recycled: detail.recycled,
      restore: detail.restore,
      approvalAnswer: detail.approvalAnswer,
    };
  });

export const log = os.jobs.log
  .use(requirePermission('read'))
  .handler(async ({ context, input, errors }) => {
    const text = await context.deps.engine.jobLog(input.id);
    if (text === null) throw errors.NOT_FOUND();
    return { log: text };
  });

export const pause = os.jobs.pause
  .use(requirePermission('jobs:manage'))
  .handler(({ context, input, errors }) => {
    if (!findJob(context.deps.db, input.id)) throw errors.NOT_FOUND();
    if (context.deps.engine.scheduler.pauseJob(input.id) !== 'ok') throw errors.JOB_NOT_ACTIVE();
    return { ok: true as const };
  });

export const resume = os.jobs.resume
  .use(requirePermission('jobs:manage'))
  .handler(({ context, input, errors }) => {
    if (!findJob(context.deps.db, input.id)) throw errors.NOT_FOUND();
    if (context.deps.engine.scheduler.resumeJob(input.id) !== 'ok') {
      throw errors.JOB_NOT_ACTIVE({ message: 'The job is not paused' });
    }
    return { ok: true as const };
  });

export const retryFailed = os.jobs.retryFailed
  .use(requirePermission('jobs:manage'))
  .handler(({ context }) => context.deps.engine.queue.retryFailed());

export const cancel = os.jobs.cancel
  .use(requirePermission('jobs:manage'))
  .handler(({ context, input, errors }) => {
    if (!findJob(context.deps.db, input.id)) throw errors.NOT_FOUND();
    // `already`: a cancel under way answers ok, as it always has.
    if (context.deps.engine.scheduler.cancelJob(input.id) === 'not-active') {
      throw errors.JOB_NOT_ACTIVE();
    }
    return { ok: true as const };
  });

/**
 * Every job that has not finished (queued, running, paused), optionally of one library, through
 * the same scheduler cancel as `cancel`: a running ffmpeg is killed and its temp output removed.
 * A job replacing its file, or past its first write, is left to finish (`writing`): its cancel
 * could not undo the write. Queued jobs go first, so freeing a lane never starts one of them. A
 * job that finished meanwhile, or whose cancel was already under way, is not counted. One cancel
 * that throws is logged and counted in `failed`; the others still run.
 */
export const cancelAll = os.jobs.cancelAll
  .use(requirePermission('jobs:manage'))
  .handler(({ context, input, errors }) => {
    const { db, engine, log } = context.deps;
    const { scheduler } = engine;
    if (scheduler.isStopping) {
      throw errors.JOB_NOT_ACTIVE({ message: 'The server is stopping; nothing was canceled' });
    }
    const jobs = jobsInStates(db, [...ACTIVE_JOB_STATES]).filter(
      (j) => input.libraryId === undefined || j.libraryId === input.libraryId,
    );
    const queuedFirst = [
      ...jobs.filter((j) => j.state === 'queued'),
      ...jobs.filter((j) => j.state !== 'queued'),
    ];
    const out = { cancelled: 0, writing: 0, failed: 0 };
    for (const job of queuedFirst) {
      try {
        const r = scheduler.cancelJob(job.id, { beforeWrite: true });
        if (r === 'ok') out.cancelled++;
        else if (r === 'writing') out.writing++;
      } catch (err) {
        out.failed++;
        log.error({
          msg: 'cancel all: a job could not be canceled',
          job: job.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return out;
  });

// Session-only: any API token is refused; no MCP tool wraps it. Playing and downloading are the
// plain route in http/test-output.ts.
export const deleteTestOutput = os.jobs.deleteTestOutput
  .use(requireHumanPermission('jobs:manage', 'Test outputs are handled in the UI'))
  .handler(async ({ context, input, errors }) => {
    if (!(await context.deps.engine.testOutputs.remove(input.id, 'deleted'))) {
      throw errors.NOT_FOUND();
    }
    return { ok: true as const };
  });

const jobTarget = (job: { id: string; path: string }) => ({
  kind: 'job',
  id: job.id,
  name: basename(job.path),
});

/** Who answers: the signed-in person, and the token when the answer comes through one. */
function answererOf(auth: Exclude<AuthContext, { kind: 'none' }>): Answerer {
  const token = auth.kind === 'token' ? auth : null;
  return {
    userId: auth.user.id,
    username: auth.user.username,
    tokenId: token?.tokenId ?? null,
    tokenName: token?.tokenName ?? null,
  };
}

// A session, or a token with `jobs:approve` (approve_job and reject_job over MCP). The answer is
// recorded as the token's user, with the token. JOB_NOT_ACTIVE when nothing waits (answered already, or never parked).
export const approve = os.jobs.approve
  .use(requirePermission('jobs:approve'))
  .handler(({ context, input, errors }) => {
    const job = findJob(context.deps.db, input.id);
    if (!job) throw errors.NOT_FOUND();
    if (context.deps.engine.approve(input.id, answererOf(context.auth)) !== 'ok') {
      throw errors.JOB_NOT_ACTIVE({ message: 'The job is not waiting for approval' });
    }
    // About one file: its name is the target (approving lets the result replace the original).
    recordAudit(context, 'job.approved', { target: jobTarget(job) });
    return { ok: true as const };
  });

export const reject = os.jobs.reject
  .use(requirePermission('jobs:approve'))
  .handler(({ context, input, errors }) => {
    const job = findJob(context.deps.db, input.id);
    if (!job) throw errors.NOT_FOUND();
    if (context.deps.engine.reject(input.id, answererOf(context.auth)) !== 'ok') {
      throw errors.JOB_NOT_ACTIVE({ message: 'The job is not waiting for approval' });
    }
    recordAudit(context, 'job.rejected', { target: jobTarget(job) });
    return { ok: true as const };
  });

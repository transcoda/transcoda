import { basename } from 'node:path';
import {
  ACTIVE_JOB_STATES,
  type JobPlan,
  type JobState,
  planSummary,
  RUN_OUTCOME_KEYS,
} from '@transcoda/shared';
import type { Database } from '../open.ts';
import { DEPENDS_ON_SIZE_SQL, SIDECARS_ONLY_MATCH_SQL, SIDECARS_ONLY_SQL } from './jobs/jobs.ts';

export interface RunRow {
  id: string;
  libraryId: string;
  workflowId: string;
  workflowVersion: number;
  requestedPath: string;
  dryRun: boolean;
  /** Dry runs only: every job encodes, verifies and measures for real, then stops before the first write. */
  testEncode: boolean;
  force: boolean;
  createdBy: string;
  /** Started through this API token (who-did-what); null for a session or the server itself. */
  createdByTokenId: string | null;
  /** `library`: the library's feeder chose the workflow (its run hours apply); else `manual`. */
  source: RunSource;
  note: string | null;
  createdAt: string;
}

export type RunSource = 'manual' | 'library';

/** The source a run is stored with: `library` (its run hours apply) for a real library run. */
export function storedRunSource(
  source: 'library' | 'manual' | 'runHours',
  dryRun: boolean,
): RunSource {
  if (source === 'runHours') return 'library';
  return source === 'library' && !dryRun ? 'library' : 'manual';
}

export type RunCounts = Record<(typeof RUN_OUTCOME_KEYS)[number], number> & {
  total: number;
  beforeBytes: number;
  afterBytes: number;
  /** The part of `dry_run` whose size gate decides after encoding (#41). */
  dependsOnSize: number;
  /**
   * The part of `done` and `dry_run` that wrote (or would write) subtitle files alone and kept the
   * video as it is (#366); `beforeBytes` and `afterBytes` leave these out.
   */
  sidecarsOnly: number;
};

interface DbRun {
  id: string;
  library_id: string;
  workflow_id: string;
  workflow_version: number;
  requested_path: string;
  dry_run: number;
  test_encode: number;
  force: number;
  created_by: string;
  created_by_token_id: string | null;
  source: RunSource;
  note: string | null;
  created_at: string;
}

const toRun = (r: DbRun): RunRow => ({
  id: r.id,
  libraryId: r.library_id,
  workflowId: r.workflow_id,
  workflowVersion: r.workflow_version,
  requestedPath: r.requested_path,
  dryRun: r.dry_run !== 0,
  testEncode: r.test_encode !== 0,
  force: r.force !== 0,
  createdBy: r.created_by,
  createdByTokenId: r.created_by_token_id,
  source: r.source,
  note: r.note,
  createdAt: r.created_at,
});

export function insertRun(
  db: Database,
  input: Omit<RunRow, 'createdAt' | 'note' | 'source' | 'createdByTokenId'> & {
    createdByTokenId?: string | null | undefined;
    note?: string | null;
    /** Default `manual`. */
    source?: RunSource;
  },
  now: Date,
): RunRow {
  const createdAt = now.toISOString();
  const source = input.source ?? 'manual';
  db.prepare(
    `INSERT INTO runs (id, library_id, workflow_id, workflow_version, requested_path, dry_run, test_encode,
       force, created_by, created_by_token_id, source, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.id,
    input.libraryId,
    input.workflowId,
    input.workflowVersion,
    input.requestedPath,
    input.dryRun ? 1 : 0,
    input.testEncode ? 1 : 0,
    input.force ? 1 : 0,
    input.createdBy,
    input.createdByTokenId ?? null,
    source,
    input.note ?? null,
    createdAt,
  );
  return {
    ...input,
    createdByTokenId: input.createdByTokenId ?? null,
    source,
    note: input.note ?? null,
    createdAt,
  };
}

export function findRun(db: Database, id: string): RunRow | null {
  const r = db.prepare('SELECT * FROM runs WHERE id = ?').get(id) as DbRun | undefined;
  return r ? toRun(r) : null;
}

/** Newest first. */
export function listRuns(db: Database, opts: { limit: number }): RunRow[] {
  const rows = db
    .prepare('SELECT * FROM runs ORDER BY created_at DESC, rowid DESC LIMIT ?')
    .all(opts.limit) as DbRun[];
  return rows.map(toRun);
}

/**
 * Jobs of a run per outcome; a queued job counts as `queued` and every other active state as
 * `in_progress`, so the keys sum to `total`. Bytes are summed over the results of `done` jobs.
 */
export function runCounts(db: Database, runId: string): RunCounts {
  const counts = Object.fromEntries(RUN_OUTCOME_KEYS.map((k) => [k, 0])) as RunCounts;
  counts.total = 0;
  const rows = db
    .prepare('SELECT state, COUNT(*) AS n FROM jobs WHERE run_id = ? GROUP BY state')
    .all(runId) as { state: JobState; n: number }[];
  for (const { state, n } of rows) {
    // Every final state is a RUN_OUTCOME_KEYS key.
    const key =
      state === 'queued'
        ? 'queued'
        : ACTIVE_JOB_STATES.includes(state)
          ? 'in_progress'
          : (state as (typeof RUN_OUTCOME_KEYS)[number]);
    counts[key] += n;
    counts.total += n;
  }
  const bytes = db
    .prepare(
      `SELECT COALESCE(SUM(r.before_bytes), 0) AS beforeBytes, COALESCE(SUM(r.after_bytes), 0) AS afterBytes
       FROM jobs j JOIN job_results r ON r.job_id = j.id
       WHERE j.run_id = ? AND j.state = 'done' AND r.outcome = 'done' AND ${SIDECARS_ONLY_SQL('r')} = 0`,
    )
    .get(runId) as { beforeBytes: number; afterBytes: number };
  counts.beforeBytes = bytes.beforeBytes;
  counts.afterBytes = bytes.afterBytes;
  counts.dependsOnSize = (
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM jobs j JOIN job_results r ON r.job_id = j.id
         WHERE j.run_id = ? AND ${DEPENDS_ON_SIZE_SQL}`,
      )
      .get(runId) as { n: number }
  ).n;
  counts.sidecarsOnly = (
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM job_results r CROSS JOIN jobs j ON j.id = r.job_id
         WHERE ${SIDECARS_ONLY_MATCH_SQL('r')} AND j.run_id = ? AND j.state IN ('done', 'dry_run')`,
      )
      .get(runId) as { n: number }
  ).n;
  return counts;
}

/** One file of a run, as the run page lists it. */
export interface RunFile {
  jobId: string;
  fileName: string;
  filePath: string;
  state: JobState;
  reason: string | null;
  beforeBytes: number | null;
  afterBytes: number | null;
  replacedTo: 'recycle' | 'deleted' | null;
  workflowVersion: number;
  /** Dry runs only: the estimated output size; null for a real run or a row without one. */
  estimatedBytes: number | null;
  /** Dry runs only: what the plan would do, in one line; null without a stored plan. */
  planSummary: string | null;
  /** A plan-only dry run decided by its size gate after encoding (#41); null otherwise. */
  dependsOnSize: { minSavingPercent: number } | null;
  /** The job itself is paused (a final job never is); the queue's own pause is not included. */
  paused: boolean;
  /**
   * A `done` or `dry_run` job wrote (or would write) subtitle files alone and kept the video as it
   * is (its plan's `sidecarsOnly`, as `RunCounts.sidecarsOnly` counts them).
   */
  sidecarsOnly: boolean;
}

/** Every job of a run, in queue order. */
export function listRunFiles(db: Database, runId: string): RunFile[] {
  const rows = db
    .prepare(
      `SELECT j.id AS jobId, j.path AS filePath, j.state AS state, j.reason AS reason,
         COALESCE(r.before_bytes,
           CASE WHEN j.state = 'already_processed' THEN f.size_bytes END) AS beforeBytes,
         r.after_bytes AS afterBytes, r.replaced_to AS replacedTo,
         j.workflow_version AS workflowVersion, j.dry_run AS dryRun,
         r.estimated_bytes AS estimatedBytes, r.plan AS plan, j.paused AS paused,
         ${SIDECARS_ONLY_SQL('r')} AS sidecarsOnly
       FROM jobs j LEFT JOIN job_results r ON r.job_id = j.id
         LEFT JOIN files f ON f.id = j.file_id
       WHERE j.run_id = ? ORDER BY j.rowid`,
    )
    .all(runId) as (Omit<
    RunFile,
    'fileName' | 'planSummary' | 'dependsOnSize' | 'paused' | 'sidecarsOnly'
  > & { dryRun: number; paused: number; plan: string | null; sidecarsOnly: number })[];
  return rows.map((r) => {
    // Dry runs only: the stored plan, parsed once for the summary and the size-gate outcome.
    const plan = r.dryRun !== 0 && r.plan !== null ? (JSON.parse(r.plan) as JobPlan) : null;
    return {
      jobId: r.jobId,
      fileName: basename(r.filePath),
      filePath: r.filePath,
      state: r.state,
      reason: r.reason,
      beforeBytes: r.beforeBytes,
      afterBytes: r.afterBytes,
      replacedTo: r.replacedTo,
      workflowVersion: r.workflowVersion,
      estimatedBytes: r.dryRun !== 0 ? r.estimatedBytes : null,
      planSummary: plan ? planSummary(plan) : null,
      dependsOnSize: r.state === 'dry_run' ? (plan?.dependsOnSize ?? null) : null,
      paused: r.paused !== 0,
      sidecarsOnly: (r.state === 'done' || r.state === 'dry_run') && r.sidecarsOnly === 1,
    };
  });
}

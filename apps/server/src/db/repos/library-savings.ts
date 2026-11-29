// What the likely-savings estimate reads: a library's files with the probe and size they have
// now, and the measured results its ratios come from. Nothing here reads a file from disk.
import { probeSummarySql } from '../migrations/0025_probe_summary.ts';
import type { Database } from '../open.ts';
import { SIDECARS_ONLY_SQL } from './jobs/jobs.ts';
import { replacedSql } from './library-files.ts';

/**
 * The listed files of a library (present, with a job), as row ids in table order: what an
 * estimate walks, read a batch at a time with {@link readSavingsFiles}.
 */
export function listSavingsFileIds(db: Database, libraryId: string): number[] {
  const rows = db
    .prepare(
      `SELECT rowid AS rid FROM files
       WHERE library_id = ? AND gone_at IS NULL AND latest_job_id IS NOT NULL ORDER BY rowid`,
    )
    .all(libraryId) as { rid: number }[];
  return rows.map((r) => r.rid);
}

/** One file as the estimate sees it now. */
export interface SavingsFileRow {
  path: string;
  /** The size now: the output's when the latest job's output is what is there. */
  sizeBytes: number;
  mtimeMs: number;
  /** `fingerprintKey` as the files table stores it (the source's or the output's). */
  fingerprint: string;
  /**
   * The stored probe of what is there now (JSON): the latest job's output probe when that output
   * is there, else the probe the file was last read with; null when there is none.
   */
  probe: string | null;
}

/**
 * The files with these row ids (a batch of {@link listSavingsFileIds}), in row-id order; a file
 * that went away since is left out. The same "now" rule as the statistics and the file page.
 */
export function readSavingsFiles(db: Database, rowids: readonly number[]): SavingsFileRow[] {
  if (rowids.length === 0) return [];
  const marks = rowids.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT f.path, f.mtime_ms, f.fingerprint,
         COALESCE(${replacedSql('f.latest_job_id')}, 0) AS rep,
         f.size_bytes, r.after_bytes, f.last_probe, r.output_probe
       FROM files f LEFT JOIN job_results r ON r.job_id = f.latest_job_id
       WHERE f.rowid IN (${marks}) AND f.gone_at IS NULL ORDER BY f.rowid`,
    )
    .all(...rowids) as {
    path: string;
    mtime_ms: number;
    fingerprint: string;
    rep: number;
    size_bytes: number;
    after_bytes: number | null;
    last_probe: string | null;
    output_probe: string | null;
  }[];
  return rows.map((r) => {
    const rep = r.rep !== 0;
    return {
      path: r.path,
      sizeBytes: rep && r.after_bytes !== null ? r.after_bytes : r.size_bytes,
      mtimeMs: r.mtime_ms,
      fingerprint: r.fingerprint,
      // A replace from before output probes were kept has none: what is there now is unknown.
      probe: rep ? r.output_probe : r.last_probe,
    };
  });
}

/** A result whose output was measured: the source and output sizes and what made the output. */
export interface MeasuredResult {
  beforeBytes: number;
  afterBytes: number;
  /** The ffmpeg command line the output came from. */
  command: string;
  /** The summary of the job's source probe (migration 25's shape, JSON); null without a probe. */
  sourceSummary: string | null;
}

/**
 * The newest `limit` results whose encode was measured, from any workflow and library: a real
 * run that replaced (`done`) or kept the original after encoding (a size gate or a rejected
 * approval: the output was measured all the same), and test-encode dry runs. A `done` result that
 * wrote the track changes only is left out: its size is not the encode's. So is a job that only
 * wrote subtitle files: it kept the video, and its command is the extraction. Results without a
 * source probe or a command cannot be put in a class and are left out too.
 */
export function listMeasuredResults(db: Database, limit: number): MeasuredResult[] {
  const rows = db
    .prepare(
      `SELECT r.before_bytes, r.after_bytes, r.command, ${probeSummarySql('j.probe')} AS summary
       FROM job_results r JOIN jobs j ON j.id = r.job_id
       WHERE r.before_bytes > 0 AND r.after_bytes > 0 AND r.command IS NOT NULL
         AND j.probe IS NOT NULL
         AND (r.outcome IN ('done', 'kept_original') OR (r.outcome = 'dry_run' AND j.test_encode = 1))
         AND NOT (r.outcome = 'done' AND COALESCE(j.reason, '') LIKE 'saved only %')
         AND ${SIDECARS_ONLY_SQL('r')} = 0
       ORDER BY r.created_at DESC, r.rowid DESC LIMIT ?`,
    )
    .all(limit) as {
    before_bytes: number;
    after_bytes: number;
    command: string;
    summary: string | null;
  }[];
  return rows.map((r) => ({
    beforeBytes: r.before_bytes,
    afterBytes: r.after_bytes,
    command: r.command,
    sourceSummary: r.summary,
  }));
}

import type { JobPlan, JsonValue } from '@transcoda/shared';
import type { Database } from '../../open.ts';
import { toJson } from './rows.ts';

// Results parked by an Approval finish step until a person approves or rejects them
// (docs/dev/engine.md, "Approval"): one row per job, gone with the job.

export interface ApprovalRow {
  jobId: string;
  /** The Approval node that parked the result. */
  nodeId: string;
  parkedAt: string;
  /** When the job is rejected for want of an answer. */
  expiresAt: string;
  beforeBytes: number;
  afterBytes: number;
  /** The plan the job page shows while the job has no result row. */
  plan: JobPlan | null;
  /** What verify read of the parked output (a JobProbe), for the job page's before and after. */
  outputProbe: JsonValue | null;
}

interface DbApproval {
  job_id: string;
  node_id: string;
  parked_at: string;
  expires_at: string;
  before_bytes: number;
  after_bytes: number;
  plan: string | null;
  output_probe: string | null;
}

/** A JSON object cell, or null for none or a corrupt one: a bad row must not break the job page. */
function parseObject<T>(s: string | null): T | null {
  if (s === null) return null;
  try {
    const v: unknown = JSON.parse(s);
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as T) : null;
  } catch {
    return null;
  }
}

const toRow = (r: DbApproval): ApprovalRow => ({
  jobId: r.job_id,
  nodeId: r.node_id,
  parkedAt: r.parked_at,
  expiresAt: r.expires_at,
  beforeBytes: r.before_bytes,
  afterBytes: r.after_bytes,
  plan: parseObject<JobPlan>(r.plan),
  outputProbe: parseObject<JsonValue>(r.output_probe),
});

/** `resume`: what the job needs to go on waiting after a restart (see `setApprovalResume`). */
export function insertApproval(db: Database, row: ApprovalRow, resume: JsonValue = null): void {
  db.prepare(
    `INSERT INTO job_approvals (job_id, node_id, parked_at, expires_at, before_bytes, after_bytes,
       plan, output_probe, resume)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    row.jobId,
    row.nodeId,
    row.parkedAt,
    row.expiresAt,
    row.beforeBytes,
    row.afterBytes,
    toJson(row.plan),
    toJson(row.outputProbe),
    toJson(resume),
  );
}

/**
 * Replaces what a parked job needs to go on waiting after a restart (the pipeline's snapshot, as
 * JSON; engine/pipeline/approval-resume.ts reads it). False when the job has no parked result.
 */
export function setApprovalResume(db: Database, jobId: string, resume: JsonValue): boolean {
  return (
    db.prepare('UPDATE job_approvals SET resume = ? WHERE job_id = ?').run(toJson(resume), jobId)
      .changes > 0
  );
}

/**
 * The parked job's snapshot as stored; null when it has none (parked before it was kept), when
 * the job has no parked result, or when the cell is not a JSON object.
 */
export function findApprovalResume(db: Database, jobId: string): Record<string, unknown> | null {
  const r = db.prepare('SELECT resume FROM job_approvals WHERE job_id = ?').get(jobId) as
    | { resume: string | null }
    | undefined;
  return parseObject<Record<string, unknown>>(r?.resume ?? null);
}

export function findApproval(db: Database, jobId: string): ApprovalRow | null {
  const r = db.prepare('SELECT * FROM job_approvals WHERE job_id = ?').get(jobId) as
    | DbApproval
    | undefined;
  return r ? toRow(r) : null;
}

/** False when the job had no parked result. */
export function deleteApproval(db: Database, jobId: string): boolean {
  return db.prepare('DELETE FROM job_approvals WHERE job_id = ?').run(jobId).changes > 0;
}

/** Every parked result, oldest first. */
export function listApprovals(db: Database): ApprovalRow[] {
  return (
    db.prepare('SELECT * FROM job_approvals ORDER BY parked_at, job_id').all() as DbApproval[]
  ).map(toRow);
}

/** The bytes every parked result holds in the transcode dir now. */
export function parkedBytes(db: Database): number {
  const r = db.prepare('SELECT COALESCE(SUM(after_bytes), 0) AS n FROM job_approvals').get() as {
    n: number;
  };
  return r.n;
}

/** A person's answer to a job's parked result, kept on the job (`jobs.approval_*`). */
export interface ApprovalAnswerRow {
  answer: 'approved' | 'rejected';
  at: string;
  /** User id. */
  by: string;
  /** The API token the answer came through; null for a session. */
  tokenId: string | null;
}

export function recordApprovalAnswer(db: Database, jobId: string, row: ApprovalAnswerRow): void {
  db.prepare(
    `UPDATE jobs SET approval_answer = ?, approval_at = ?, approval_by = ?, approval_token_id = ?
     WHERE id = ?`,
  ).run(row.answer, row.at, row.by, row.tokenId, jobId);
}

/** The job's answer; null when nobody answered (yet, or at all: it expired or never parked). */
export function findApprovalAnswer(db: Database, jobId: string): ApprovalAnswerRow | null {
  const r = db
    .prepare(
      'SELECT approval_answer, approval_at, approval_by, approval_token_id FROM jobs WHERE id = ?',
    )
    .get(jobId) as
    | {
        approval_answer: 'approved' | 'rejected' | null;
        approval_at: string | null;
        approval_by: string | null;
        approval_token_id: string | null;
      }
    | undefined;
  if (!r || r.approval_answer === null || r.approval_at === null || r.approval_by === null) {
    return null;
  }
  return {
    answer: r.approval_answer,
    at: r.approval_at,
    by: r.approval_by,
    tokenId: r.approval_token_id,
  };
}

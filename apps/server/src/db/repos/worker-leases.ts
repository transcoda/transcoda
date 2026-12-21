// A job's encode handed to a remote worker (migration 0038_workers.ts; docs/workers.md). The
// lease id is also the fencing token: only a `live` lease is answered.
import type { Database } from '../open.ts';

export type LeaseState = 'live' | 'uploaded' | 'released' | 'lost' | 'cancelled';

export interface LeaseRow {
  id: string;
  workerId: string;
  jobId: string;
  attempt: number;
  slot: string;
  state: LeaseState;
  expiresAt: string;
  createdAt: string;
  endedAt: string | null;
}

interface RawLease {
  id: string;
  worker_id: string;
  job_id: string;
  attempt: number;
  slot: string;
  state: LeaseState;
  expires_at: string;
  created_at: string;
  ended_at: string | null;
}

const fromRaw = (r: RawLease): LeaseRow => ({
  id: r.id,
  workerId: r.worker_id,
  jobId: r.job_id,
  attempt: r.attempt,
  slot: r.slot,
  state: r.state,
  expiresAt: r.expires_at,
  createdAt: r.created_at,
  endedAt: r.ended_at,
});

/**
 * A new live lease, and the job marked as encoded on the worker, in one transaction. Throws when
 * the job already has a live lease (`worker_leases_one_live`).
 */
export function insertLease(db: Database, l: Omit<LeaseRow, 'state' | 'endedAt'>): void {
  db.transaction(() => {
    db.prepare(
      `INSERT INTO worker_leases (id, worker_id, job_id, attempt, slot, state, expires_at, created_at) VALUES (?, ?, ?, ?, ?, 'live', ?, ?)`,
    ).run(l.id, l.workerId, l.jobId, l.attempt, l.slot, l.expiresAt, l.createdAt);
    db.prepare('UPDATE jobs SET worker_id = ? WHERE id = ?').run(l.workerId, l.jobId);
  })();
}

export function findLease(db: Database, id: string): LeaseRow | null {
  const r = db.prepare('SELECT * FROM worker_leases WHERE id = ?').get(id) as RawLease | undefined;
  return r ? fromRaw(r) : null;
}

/** Moves a live lease's expiry; false when it is no longer live (or gone). */
export function extendLease(db: Database, id: string, expiresAt: string): boolean {
  return (
    db
      .prepare(`UPDATE worker_leases SET expires_at = ? WHERE id = ? AND state = 'live'`)
      .run(expiresAt, id).changes > 0
  );
}

/**
 * Ends a live lease. Only an `uploaded` lease leaves the job marked as encoded on its worker; any
 * other end clears the mark, since the encode may run elsewhere next. False when it was not live.
 */
export function endLease(
  db: Database,
  id: string,
  state: Exclude<LeaseState, 'live'>,
  at: string,
): boolean {
  return db.transaction(() => {
    const row = findLease(db, id);
    const changed =
      db
        .prepare(`UPDATE worker_leases SET state = ?, ended_at = ? WHERE id = ? AND state = 'live'`)
        .run(state, at, id).changes > 0;
    if (changed && row && state !== 'uploaded') {
      db.prepare('UPDATE jobs SET worker_id = NULL WHERE id = ? AND worker_id = ?').run(
        row.jobId,
        row.workerId,
      );
    }
    return changed;
  })();
}

/**
 * At start: every lease still live belongs to a server process that is gone, so each is lost.
 * Returns how many.
 */
export function loseLiveLeases(db: Database, at: string): number {
  return db.transaction(() => {
    db.prepare(
      `UPDATE jobs SET worker_id = NULL WHERE id IN (SELECT job_id FROM worker_leases WHERE state = 'live')`,
    ).run();
    return db
      .prepare(`UPDATE worker_leases SET state = 'lost', ended_at = ? WHERE state = 'live'`)
      .run(at).changes;
  })();
}

/** How many of a job's leases were lost (their worker stopped answering, or gave up). */
export function countLostLeases(db: Database, jobId: string): number {
  return (
    db
      .prepare(`SELECT COUNT(*) AS n FROM worker_leases WHERE job_id = ? AND state = 'lost'`)
      .get(jobId) as { n: number }
  ).n;
}

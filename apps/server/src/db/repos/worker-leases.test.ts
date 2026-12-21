import { describe, expect, it } from 'vitest';
import { createTestDb } from '../testing.ts';
import { createUser } from './users.ts';
import { endLease, extendLease, findLease, insertLease, loseLiveLeases } from './worker-leases.ts';
import { insertWorker } from './workers.ts';

const T = '2026-01-01T00:00:00.000Z';
const LATER = '2026-01-01T00:01:00.000Z';

function setup() {
  const db = createTestDb();
  const admin = createUser(
    db,
    { username: 'admin', passwordHash: 'h', role: 'admin' },
    new Date(T),
  );
  db.exec(`
INSERT INTO api_tokens (id, user_id, name, token_hash, scopes, created_at) VALUES ('t1', '${admin.id}', 'w', 'h1', '["worker"]', '${T}');
INSERT INTO workflows (id, kind, name, current_version, created_at, updated_at) VALUES ('w1', 'workflow', 'Shrink', 1, '${T}', '${T}');
INSERT INTO libraries (id, name, path, created_at, updated_at) VALUES ('l1', 'Lib', '/media', '${T}', '${T}');
INSERT INTO runs (id, library_id, workflow_id, workflow_version, requested_path, dry_run, force, created_by, created_at) VALUES ('r1', 'l1', 'w1', 1, '/media', 0, 0, 'u1', '${T}');
INSERT INTO jobs (id, run_id, library_id, path, workflow_id, workflow_version, dry_run, state, queued_at, updated_at) VALUES ('j1', 'r1', 'l1', '/media/a.mkv', 'w1', 1, 0, 'encoding', '${T}', '${T}');
`);
  insertWorker(db, { id: 'k1', name: 'Attic', tokenId: 't1', createdAt: T, createdBy: admin.id });
  const lease = (id: string) =>
    insertLease(db, {
      id,
      workerId: 'k1',
      jobId: 'j1',
      attempt: 1,
      slot: 'k1/encode',
      expiresAt: LATER,
      createdAt: T,
    });
  const workerOfJob = () =>
    (db.prepare(`SELECT worker_id FROM jobs WHERE id = 'j1'`).get() as { worker_id: string | null })
      .worker_id;
  return { db, lease, workerOfJob };
}

describe('worker leases repo', () => {
  it('a lease marks the job as encoded on its worker; one live lease per job', () => {
    const { db, lease, workerOfJob } = setup();
    lease('a');
    expect(findLease(db, 'a')).toMatchObject({ state: 'live', workerId: 'k1', expiresAt: LATER });
    expect(workerOfJob()).toBe('k1');
    expect(() => lease('b')).toThrow(/UNIQUE/);
  });

  it('extends and ends only a live lease; an end other than uploaded clears the job mark', () => {
    const { db, lease, workerOfJob } = setup();
    lease('a');
    expect(extendLease(db, 'a', '2026-01-01T00:02:00.000Z')).toBe(true);
    expect(endLease(db, 'a', 'lost', LATER)).toBe(true);
    expect(endLease(db, 'a', 'uploaded', LATER)).toBe(false);
    expect(extendLease(db, 'a', LATER)).toBe(false);
    expect(findLease(db, 'a')).toMatchObject({ state: 'lost', endedAt: LATER });
    expect(workerOfJob()).toBeNull();
    lease('b');
    expect(endLease(db, 'b', 'uploaded', LATER)).toBe(true);
    expect(workerOfJob()).toBe('k1');
  });

  it('at start every live lease is lost', () => {
    const { db, lease, workerOfJob } = setup();
    lease('a');
    expect(loseLiveLeases(db, LATER)).toBe(1);
    expect(findLease(db, 'a')?.state).toBe('lost');
    expect(workerOfJob()).toBeNull();
    expect(loseLiveLeases(db, LATER)).toBe(0);
  });
});

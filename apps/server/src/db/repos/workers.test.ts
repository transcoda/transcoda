import { describe, expect, it } from 'vitest';
import { createTestDb } from '../testing.ts';
import { createUser } from './users.ts';
import { findWorkerByTokenId, insertWorker, listWorkers, liveLeaseCounts } from './workers.ts';

const T = '2026-01-01T00:00:00.000Z';

function setup() {
  const db = createTestDb();
  const admin = createUser(
    db,
    { username: 'admin', passwordHash: 'h', role: 'admin' },
    new Date(T),
  );
  const token = (id: string) =>
    db
      .prepare(
        `INSERT INTO api_tokens (id, user_id, name, token_hash, scopes, created_at) VALUES (?, ?, ?, ?, '["worker"]', ?)`,
      )
      .run(id, admin.id, id, `hash-${id}`, T);
  const add = (id: string, name: string) => {
    token(`t-${id}`);
    insertWorker(db, { id, name, tokenId: `t-${id}`, createdAt: T, createdBy: admin.id });
  };
  return { db, add };
}

describe('workers repo', () => {
  it('lists workers by name, as added: enabled, CPU encodes on, nothing heard yet', () => {
    const { db, add } = setup();
    add('k2', 'cellar');
    add('k1', 'Attic');
    expect(listWorkers(db).map((w) => w.name)).toEqual(['Attic', 'cellar']);
    expect(findWorkerByTokenId(db, 't-k1')).toMatchObject({
      id: 'k1',
      enabled: true,
      cpuEncodes: true,
      maxSlots: null,
      capabilities: null,
      lastSeenAt: null,
    });
    expect(findWorkerByTokenId(db, 'other')).toBeNull();
  });

  it("reads a worker's probe only when it parses: its words are outside data", () => {
    const { db, add } = setup();
    add('k1', 'Attic');
    add('k2', 'Cellar');
    add('k3', 'Shed');
    const caps = {
      available: true,
      path: '/usr/lib/jellyfin-ffmpeg/ffmpeg',
      version: '8.1',
      encoders: ['libx265'],
      hwaccels: [],
      filters: [],
    };
    const set = db.prepare('UPDATE workers SET capabilities = ? WHERE id = ?');
    set.run(JSON.stringify(caps), 'k1');
    set.run('{"available": "maybe"}', 'k2');
    set.run('not json', 'k3');
    expect(listWorkers(db).map((w) => [w.name, w.capabilities])).toEqual([
      ['Attic', caps],
      ['Cellar', null],
      ['Shed', null],
    ]);
  });

  it('counts the live leases of each worker', () => {
    const { db, add } = setup();
    add('k1', 'Attic');
    add('k2', 'Cellar');
    db.exec(`
INSERT INTO workflows (id, kind, name, current_version, created_at, updated_at) VALUES ('w1', 'workflow', 'Shrink', 1, '${T}', '${T}');
INSERT INTO libraries (id, name, path, created_at, updated_at) VALUES ('l1', 'Lib', '/media', '${T}', '${T}');
INSERT INTO runs (id, library_id, workflow_id, workflow_version, requested_path, dry_run, force, created_by, created_at) VALUES ('r1', 'l1', 'w1', 1, '/media', 0, 0, 'u1', '${T}');
INSERT INTO jobs (id, run_id, library_id, path, workflow_id, workflow_version, dry_run, state, queued_at, updated_at) VALUES ('j1', 'r1', 'l1', '/media/a.mkv', 'w1', 1, 0, 'encoding', '${T}', '${T}');
INSERT INTO jobs (id, run_id, library_id, path, workflow_id, workflow_version, dry_run, state, queued_at, updated_at) VALUES ('j2', 'r1', 'l1', '/media/b.mkv', 'w1', 1, 0, 'encoding', '${T}', '${T}');
INSERT INTO worker_leases (id, worker_id, job_id, attempt, slot, state, expires_at, created_at) VALUES ('a', 'k1', 'j1', 1, 'k1/encode', 'live', '${T}', '${T}');
INSERT INTO worker_leases (id, worker_id, job_id, attempt, slot, state, expires_at, created_at) VALUES ('b', 'k1', 'j2', 1, 'k1/encode', 'live', '${T}', '${T}');
INSERT INTO worker_leases (id, worker_id, job_id, attempt, slot, state, expires_at, created_at) VALUES ('c', 'k2', 'j1', 1, 'k2/encode', 'lost', '${T}', '${T}');
`);
    expect(liveLeaseCounts(db)).toEqual(new Map([['k1', 2]]));
  });
});

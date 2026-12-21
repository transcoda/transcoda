import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrate } from '../migrate.ts';
import { closeDatabase, type Database, openDatabase } from '../open.ts';
import { migrations } from './index.ts';

const T = '2026-01-01T00:00:00.000Z';
const LATER = '2026-01-01T00:01:00.000Z';

describe('migration 0038', () => {
  let dir: string;
  let backupDir: string;
  let db: Database;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'transcoda-0038-'));
    backupDir = path.join(dir, 'backups');
    db = openDatabase(path.join(dir, 'app.sqlite'));
    migrate(db, migrations.slice(0, 37), { backupDir });
    db.prepare(
      `INSERT INTO users (id, username, password_hash, role, created_at) VALUES ('u1', 'robin', '', 'admin', ?)`,
    ).run(T);
    db.prepare(
      `INSERT INTO api_tokens (id, user_id, name, token_hash, scopes, created_at) VALUES ('t1', 'u1', 'Worker', 'h1', '["worker"]', ?)`,
    ).run(T);
    db.prepare(
      `INSERT INTO workflows (id, kind, name, current_version, created_at, updated_at)
       VALUES ('w1', 'workflow', 'Shrink', 1, ?, ?)`,
    ).run(T, T);
    db.prepare(
      `INSERT INTO libraries (id, name, path, created_at, updated_at)
       VALUES ('l1', 'Lib', '/media', ?, ?)`,
    ).run(T, T);
    db.prepare(
      `INSERT INTO runs (id, library_id, workflow_id, workflow_version, requested_path, dry_run, force, created_by, created_at)
       VALUES ('r1', 'l1', 'w1', 1, '/media', 0, 0, 'u1', ?)`,
    ).run(T);
    db.prepare(
      `INSERT INTO jobs (id, run_id, library_id, path, workflow_id, workflow_version, dry_run, state, queued_at, updated_at)
       VALUES ('j1', 'r1', 'l1', '/media/a.mkv', 'w1', 1, 0, 'queued', ?, ?)`,
    ).run(T, T);
  });
  afterEach(() => {
    closeDatabase(db);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const migrated = () =>
    expect(migrate(db, migrations.slice(0, 38), { backupDir }).applied).toEqual(['0038_workers']);
  const addWorker = (id: string, name: string, tokenId: string | null = null) =>
    db
      .prepare(
        `INSERT INTO workers (id, name, token_id, created_at, created_by) VALUES (?, ?, ?, ?, 'u1')`,
      )
      .run(id, name, tokenId, T);
  const addLease = (id: string, state = 'live') =>
    db
      .prepare(
        `INSERT INTO worker_leases (id, worker_id, job_id, attempt, slot, state, expires_at, created_at)
         VALUES (?, 'k1', 'j1', 1, 'k1/nvidia:0', ?, ?, ?)`,
      )
      .run(id, state, LATER, T);

  it('keeps every job, encoded on this server', () => {
    migrated();
    expect(db.prepare('SELECT id, state, worker_id FROM jobs').all()).toEqual([
      { id: 'j1', state: 'queued', worker_id: null },
    ]);
  });

  it('adds a worker enabled, taking CPU encodes, with no limit and nothing heard from it yet', () => {
    migrated();
    addWorker('k1', 'Attic', 't1');
    expect(db.prepare('SELECT * FROM workers').get()).toEqual({
      id: 'k1',
      name: 'Attic',
      token_id: 't1',
      enabled: 1,
      max_slots: null,
      cpu_encodes: 1,
      app_version: null,
      ffmpeg_version: null,
      capabilities: null,
      encode_slots: null,
      last_seen_at: null,
      created_at: T,
      created_by: 'u1',
    });
  });

  it('binds a token to one worker only, and names each worker once', () => {
    migrated();
    addWorker('k1', 'Attic', 't1');
    expect(() => addWorker('k2', 'Cellar', 't1')).toThrow(/UNIQUE/);
    expect(() => addWorker('k3', 'Attic')).toThrow(/UNIQUE/);
    expect(() => addWorker('k4', 'Shed', 'missing')).toThrow(/FOREIGN KEY/);
  });

  it('refuses a negative slot count and a flag that is not 0 or 1', () => {
    migrated();
    addWorker('k1', 'Attic');
    const set = (column: string, value: number) =>
      db.prepare(`UPDATE workers SET ${column} = ? WHERE id = 'k1'`).run(value);
    expect(() => set('max_slots', -1)).toThrow(/CHECK/);
    expect(() => set('encode_slots', -1)).toThrow(/CHECK/);
    expect(() => set('enabled', 2)).toThrow(/CHECK/);
    expect(() => set('cpu_encodes', 2)).toThrow(/CHECK/);
    expect(set('max_slots', 0).changes).toBe(1);
  });

  it('keeps one live lease per job and only the known lease states', () => {
    migrated();
    addWorker('k1', 'Attic');
    addLease('l1');
    expect(() => addLease('l2')).toThrow(/UNIQUE/);
    db.prepare(`UPDATE worker_leases SET state = 'lost', ended_at = ? WHERE id = 'l1'`).run(LATER);
    addLease('l2');
    expect(() => addLease('l3', 'expired')).toThrow(/CHECK/);
  });

  it('removing a worker drops its leases and clears it from its jobs', () => {
    migrated();
    addWorker('k1', 'Attic', 't1');
    addLease('l1');
    db.prepare(`UPDATE jobs SET worker_id = 'k1' WHERE id = 'j1'`).run();
    db.prepare(`DELETE FROM workers WHERE id = 'k1'`).run();
    expect(db.prepare('SELECT COUNT(*) AS n FROM worker_leases').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT worker_id FROM jobs').get()).toEqual({ worker_id: null });
  });
});

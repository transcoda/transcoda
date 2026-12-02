import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrate } from '../migrate.ts';
import { closeDatabase, type Database, openDatabase } from '../open.ts';
import { migrations } from './index.ts';

const T = '2026-01-01T00:00:00.000Z';

describe('migration 0033', () => {
  let dir: string;
  let backupDir: string;
  let db: Database;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'transcoda-0033-'));
    backupDir = path.join(dir, 'backups');
    db = openDatabase(path.join(dir, 'app.sqlite'));
    migrate(db, migrations.slice(0, 32), { backupDir });
    db.prepare(
      `INSERT INTO workflows (id, kind, name, current_version, created_at, updated_at)
       VALUES ('w1', 'workflow', 'Shrink', 1, ?, ?)`,
    ).run(T, T);
    db.prepare(
      `INSERT INTO workflow_versions (workflow_id, version, graph, format_version, note, created_by, created_at)
       VALUES ('w1', 1, '{}', 1, NULL, 'u1', ?)`,
    ).run(T);
    db.prepare(
      `INSERT INTO libraries (id, name, path, created_at, updated_at)
       VALUES ('l1', 'Lib', '/media', ?, ?)`,
    ).run(T, T);
    db.prepare(
      `INSERT INTO runs (id, library_id, workflow_id, workflow_version, requested_path, dry_run, force, created_by, created_at)
       VALUES ('r1', 'l1', 'w1', 1, '/media', 0, 0, 'u1', ?)`,
    ).run(T);
    db.prepare(
      `INSERT INTO jobs (id, run_id, library_id, path, workflow_id, workflow_version, dry_run, state, queued_at, updated_at, finished_at)
       VALUES ('j1', 'r1', 'l1', '/media/a.mkv', 'w1', 1, 0, 'done', ?, ?, ?)`,
    ).run(T, T, T);
  });
  afterEach(() => {
    closeDatabase(db);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('keeps the rows, with no token and no answer recorded before', () => {
    expect(migrate(db, migrations.slice(0, 33), { backupDir }).applied).toEqual([
      '0033_actor_tokens',
    ]);
    expect(db.prepare('SELECT created_by, created_by_token_id FROM runs').get()).toEqual({
      created_by: 'u1',
      created_by_token_id: null,
    });
    expect(
      db.prepare('SELECT created_by, created_by_token_id FROM workflow_versions').get(),
    ).toEqual({ created_by: 'u1', created_by_token_id: null });
    expect(
      db
        .prepare('SELECT approval_answer, approval_at, approval_by, approval_token_id FROM jobs')
        .get(),
    ).toEqual({
      approval_answer: null,
      approval_at: null,
      approval_by: null,
      approval_token_id: null,
    });
  });

  it('takes an approved or rejected answer only', () => {
    migrate(db, migrations.slice(0, 33), { backupDir });
    const answer = db.prepare(`UPDATE jobs SET approval_answer = ? WHERE id = 'j1'`);
    expect(answer.run('rejected').changes).toBe(1);
    expect(() => answer.run('maybe')).toThrow(/CHECK/);
  });
});

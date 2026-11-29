import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrate } from '../migrate.ts';
import { closeDatabase, type Database, openDatabase } from '../open.ts';
import { migrations } from './index.ts';

const T = '2026-01-01T00:00:00.000Z';

describe('migration 0029', () => {
  let dir: string;
  let backupDir: string;
  let db: Database;
  const addJob = (id: string, plan: string | null) => {
    db.prepare(
      `INSERT INTO jobs (id, run_id, library_id, path, workflow_id, workflow_version, dry_run, test_encode, state, reason, queued_at, updated_at, finished_at)
       VALUES (?, 'r1', 'l1', ?, 'w1', 1, 0, 0, 'done', NULL, ?, ?, ?)`,
    ).run(id, `/media/${id}.mkv`, T, T, T);
    db.prepare(
      `INSERT INTO job_results (job_id, fingerprint, workflow_id, workflow_version, outcome, plan, created_at)
       VALUES (?, ?, 'w1', 1, 'done', ?, ?)`,
    ).run(id, `fp-${id}`, plan, T);
  };
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'transcoda-0029-'));
    backupDir = path.join(dir, 'backups');
    db = openDatabase(path.join(dir, 'app.sqlite'));
    migrate(db, migrations.slice(0, 28), { backupDir });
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
       VALUES ('r1', 'l1', 'w1', 1, '/media', 0, 0, 'u', ?)`,
    ).run(T);
    addJob('encoded', '{"tracks":[]}');
    addJob('subtitles', '{"tracks":[],"sidecarsOnly":true}');
    addJob('no-plan', null);
  });
  afterEach(() => {
    closeDatabase(db);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('indexes the results that only wrote subtitle files, and keeps every row', () => {
    expect(migrate(db, migrations.slice(0, 29), { backupDir }).applied).toEqual([
      '0029_sidecars_only_index',
    ]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM job_results').get()).toEqual({ n: 3 });
    const query = `SELECT job_id FROM job_results r WHERE json_extract(r.plan, '$.sidecarsOnly') = 1`;
    expect(db.prepare(query).all()).toEqual([{ job_id: 'subtitles' }]);
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${query}`).all() as { detail: string }[];
    expect(plan.map((p) => p.detail).join(' ')).toContain('job_results_sidecars_only');
    // A later result is indexed too.
    addJob('later', '{"sidecarsOnly":true}');
    expect(db.prepare(query).all()).toEqual([{ job_id: 'later' }, { job_id: 'subtitles' }]);
  });
});

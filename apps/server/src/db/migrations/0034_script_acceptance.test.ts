import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrate } from '../migrate.ts';
import { closeDatabase, type Database, openDatabase } from '../open.ts';
import { migrations } from './index.ts';

const T = '2026-01-01T00:00:00.000Z';

describe('migration 0034', () => {
  let dir: string;
  let backupDir: string;
  let db: Database;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'transcoda-0034-'));
    backupDir = path.join(dir, 'backups');
    db = openDatabase(path.join(dir, 'app.sqlite'));
    migrate(db, migrations.slice(0, 33), { backupDir });
    db.prepare(
      `INSERT INTO workflows (id, kind, name, current_version, created_at, updated_at)
       VALUES ('w1', 'workflow', 'Shrink', 1, ?, ?)`,
    ).run(T, T);
    db.prepare(
      `INSERT INTO workflow_versions (workflow_id, version, graph, format_version, note, created_by, created_at)
       VALUES ('w1', 1, '{}', 2, NULL, 'u1', ?)`,
    ).run(T);
  });
  afterEach(() => {
    closeDatabase(db);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('keeps the versions, with no script changes recorded before', () => {
    expect(migrate(db, migrations.slice(0, 34), { backupDir }).applied).toEqual([
      '0034_script_acceptance',
    ]);
    expect(db.prepare('SELECT created_by, script_changes FROM workflow_versions').get()).toEqual({
      created_by: 'u1',
      script_changes: null,
    });
    expect(db.prepare('SELECT COUNT(*) AS n FROM accepted_scripts').get()).toEqual({ n: 0 });
  });

  it('takes one row per SHA-256 hash', () => {
    migrate(db, migrations.slice(0, 34), { backupDir });
    const accept = db.prepare(
      `INSERT INTO accepted_scripts (sha256, accepted_by, accepted_by_token_id, accepted_at)
       VALUES (?, 'u1', NULL, ?)`,
    );
    accept.run('a'.repeat(64), T);
    expect(() => accept.run('a'.repeat(64), T)).toThrow(/UNIQUE/);
    expect(() => accept.run('short', T)).toThrow(/CHECK/);
  });
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrate } from '../migrate.ts';
import { closeDatabase, type Database, openDatabase } from '../open.ts';
import { migrations } from './index.ts';

const T = '2026-01-01T00:00:00.000Z';

describe('migration 0030', () => {
  let dir: string;
  let backupDir: string;
  let db: Database;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'transcoda-0030-'));
    backupDir = path.join(dir, 'backups');
    db = openDatabase(path.join(dir, 'app.sqlite'));
    migrate(db, migrations.slice(0, 29), { backupDir });
    db.prepare(
      `INSERT INTO plugins (name, version, sha256, manifest_json, nodes_json, signed_by, installed_at, updated_at)
       VALUES ('p', '1.0.0', 'x', '{}', '[]', '2026-10', ?, ?)`,
    ).run(T, T);
  });
  afterEach(() => {
    closeDatabase(db);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('adds attested_by, NULL on every existing row, and keeps the rows', () => {
    expect(migrate(db, migrations.slice(0, 30), { backupDir }).applied).toEqual([
      '0030_plugin_attested_by',
    ]);
    expect(db.prepare('SELECT name, version, signed_by, attested_by FROM plugins').all()).toEqual([
      { name: 'p', version: '1.0.0', signed_by: '2026-10', attested_by: null },
    ]);
  });
});

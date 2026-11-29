import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrate } from '../migrate.ts';
import { closeDatabase, type Database, openDatabase } from '../open.ts';
import { migrations } from './index.ts';

const T = '2026-01-01T00:00:00.000Z';

describe('migration 0027', () => {
  let dir: string;
  let backupDir: string;
  let db: Database;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'transcoda-0027-'));
    backupDir = path.join(dir, 'backups');
    db = openDatabase(path.join(dir, 'app.sqlite'));
    migrate(db, migrations.slice(0, 26), { backupDir });
    db.prepare(
      `INSERT INTO users (id, username, password_hash, created_at) VALUES ('u1', 'admin', 'h', ?)`,
    ).run(T);
  });
  afterEach(() => {
    closeDatabase(db);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('adds an empty client_error_groups table and keeps existing rows', () => {
    expect(migrate(db, migrations.slice(0, 27), { backupDir }).applied).toEqual([
      '0027_client_error_groups',
    ]);
    expect(db.prepare('SELECT username FROM users').all()).toEqual([{ username: 'admin' }]);
    expect(db.prepare('SELECT * FROM client_error_groups').all()).toEqual([]);
    db.prepare(
      `INSERT INTO client_error_groups (group_key, first_seen_at, last_seen_at, total_count, unsent_count, last_sent_at)
       VALUES ('0123456789abcdef', ?, ?, 3, 0, ?)`,
    ).run(T, T, T);
    expect(() =>
      db
        .prepare(
          `INSERT INTO client_error_groups (group_key, first_seen_at, last_seen_at, total_count, unsent_count, last_sent_at)
           VALUES ('0123456789abcdef', ?, ?, 1, 0, ?)`,
        )
        .run(T, T, T),
    ).toThrow(/UNIQUE/);
  });
});

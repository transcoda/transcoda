import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrate } from '../migrate.ts';
import { closeDatabase, type Database, openDatabase } from '../open.ts';
import { migrations } from './index.ts';

const T = '2026-01-01T00:00:00.000Z';

describe('migration 0024', () => {
  let dir: string;
  let backupDir: string;
  let db: Database;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'transcoda-0024-'));
    backupDir = path.join(dir, 'backups');
    db = openDatabase(path.join(dir, 'app.sqlite'));
    migrate(db, migrations.slice(0, 23), { backupDir });
  });
  afterEach(() => {
    closeDatabase(db);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('starts existing accounts at 0.9.0 and keeps their rows', () => {
    db.prepare(
      `INSERT INTO users (id, username, password_hash, created_at) VALUES ('u1', 'admin', 'h', ?)`,
    ).run(T);
    expect(migrate(db, migrations.slice(0, 24), { backupDir }).applied).toEqual([
      '0024_seen_version',
    ]);
    expect(db.prepare('SELECT username, password_hash, seen_version FROM users').all()).toEqual([
      { username: 'admin', password_hash: 'h', seen_version: '0.9.0' },
    ]);
  });

  it('leaves an account made afterwards unset (its first look records the running version)', () => {
    migrate(db, migrations.slice(0, 24), { backupDir });
    db.prepare(
      `INSERT INTO users (id, username, password_hash, created_at) VALUES ('u2', 'new', 'h', ?)`,
    ).run(T);
    expect(db.prepare('SELECT seen_version FROM users').get()).toEqual({ seen_version: null });
  });
});

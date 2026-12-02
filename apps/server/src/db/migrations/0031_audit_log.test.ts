import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrate } from '../migrate.ts';
import { closeDatabase, type Database, openDatabase } from '../open.ts';
import { migrations } from './index.ts';

const T = '2026-01-01T00:00:00.000Z';

describe('migration 0031', () => {
  let dir: string;
  let backupDir: string;
  let db: Database;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'transcoda-0031-'));
    backupDir = path.join(dir, 'backups');
    db = openDatabase(path.join(dir, 'app.sqlite'));
    migrate(db, migrations.slice(0, 30), { backupDir });
    db.prepare(
      `INSERT INTO users (id, username, password_hash, created_at) VALUES ('u1', 'robin', 'h', ?)`,
    ).run(T);
  });
  afterEach(() => {
    closeDatabase(db);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('adds an empty audit_log, keeps the other rows, and refuses an update but not a delete', () => {
    expect(migrate(db, migrations.slice(0, 31), { backupDir }).applied).toEqual(['0031_audit_log']);
    expect(db.prepare('SELECT username FROM users').all()).toEqual([{ username: 'robin' }]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM audit_log').get()).toEqual({ n: 0 });

    db.prepare(
      `INSERT INTO audit_log (at, action, actor_kind, actor_user_id, actor_name) VALUES (?, 'auth.signed_in', 'user', 'u1', 'robin')`,
    ).run(T);
    expect(db.prepare('SELECT action, details FROM audit_log').get()).toEqual({
      action: 'auth.signed_in',
      details: '{}',
    });
    expect(() => db.prepare(`UPDATE audit_log SET actor_name = 'someone else'`).run()).toThrow(
      /append-only/,
    );
    expect(db.prepare('DELETE FROM audit_log').run().changes).toBe(1);
  });
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrate } from '../migrate.ts';
import { closeDatabase, type Database, openDatabase } from '../open.ts';
import { migrations } from './index.ts';

const T = '2026-01-01T00:00:00.000Z';
const LATER = '2026-02-01T00:00:00.000Z';

describe('migration 0034', () => {
  let dir: string;
  let backupDir: string;
  let db: Database;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'transcoda-0034-'));
    backupDir = path.join(dir, 'backups');
    db = openDatabase(path.join(dir, 'app.sqlite'));
    migrate(db, migrations.slice(0, 33), { backupDir });
    const user = db.prepare(
      `INSERT INTO users (id, username, password_hash, role, created_at) VALUES (?, ?, 'h', 'admin', ?)`,
    );
    user.run('u1', 'robin', T);
    user.run('u2', 'sam', T);
    const session = db.prepare(
      `INSERT INTO sessions (id_hash, user_id, created_at, last_seen_at, expires_at) VALUES (?, 'u1', ?, ?, ?)`,
    );
    session.run('s1', T, T, LATER);
    session.run('s2', LATER, LATER, LATER);
  });
  afterEach(() => {
    closeDatabase(db);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const migrated = () =>
    expect(migrate(db, migrations.slice(0, 34), { backupDir }).applied).toEqual([
      '0034_user_links',
    ]);

  it("starts each account's last sign-in from its newest session", () => {
    migrated();
    expect(db.prepare('SELECT id, last_sign_in_at FROM users ORDER BY id').all()).toEqual([
      { id: 'u1', last_sign_in_at: LATER },
      { id: 'u2', last_sign_in_at: null },
    ]);
  });

  it('keeps links by their hash, of a known kind, gone with their account', () => {
    migrated();
    const add = db.prepare(
      `INSERT INTO user_links (token_hash, user_id, kind, created_at, created_by, expires_at)
       VALUES (?, 'u2', ?, ?, 'u1', ?)`,
    );
    add.run('h1', 'invite', T, LATER);
    expect(() => add.run('h1', 'reset', T, LATER)).toThrow(/UNIQUE/);
    expect(() => add.run('h2', 'login', T, LATER)).toThrow(/CHECK/);
    expect(db.prepare('SELECT revoke_tokens FROM user_links').get()).toEqual({ revoke_tokens: 0 });
    expect(() => db.prepare(`UPDATE user_links SET revoke_tokens = 2`).run()).toThrow(/CHECK/);
    db.prepare(`DELETE FROM users WHERE id = 'u1'`).run();
    expect(db.prepare('SELECT created_by FROM user_links').get()).toEqual({ created_by: null });
    db.prepare(`DELETE FROM users WHERE id = 'u2'`).run();
    expect(db.prepare('SELECT COUNT(*) AS n FROM user_links').get()).toEqual({ n: 0 });
  });
});

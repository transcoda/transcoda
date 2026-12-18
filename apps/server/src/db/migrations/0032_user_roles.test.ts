import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrate } from '../migrate.ts';
import { closeDatabase, type Database, openDatabase } from '../open.ts';
import { migrations } from './index.ts';

const T = '2026-01-01T00:00:00.000Z';

describe('migration 0032', () => {
  let dir: string;
  let backupDir: string;
  let db: Database;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'transcoda-0032-'));
    backupDir = path.join(dir, 'backups');
    db = openDatabase(path.join(dir, 'app.sqlite'));
    migrate(db, migrations.slice(0, 31), { backupDir });
    db.prepare(
      `INSERT INTO users (id, username, password_hash, created_at) VALUES ('u1', 'robin', 'h', ?)`,
    ).run(T);
    const token = db.prepare(
      `INSERT INTO api_tokens (id, user_id, name, token_hash, scopes, created_at) VALUES (?, 'u1', ?, ?, ?, ?)`,
    );
    token.run('t1', 'manager', 'h1', '["read","jobs:manage"]', T);
    token.run('t2', 'reader', 'h2', '["read"]', T);
    token.run('t3', 'already', 'h3', '["jobs:manage","libraries:write"]', T);
  });
  afterEach(() => {
    closeDatabase(db);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const migrated = () =>
    expect(migrate(db, migrations.slice(0, 32), { backupDir }).applied).toEqual([
      '0032_user_roles',
    ]);

  it('makes the existing account an admin, enabled, with a local identity', () => {
    migrated();
    expect(db.prepare('SELECT username, role, disabled_at FROM users').all()).toEqual([
      { username: 'robin', role: 'admin', disabled_at: null },
    ]);
    expect(db.prepare('SELECT * FROM user_identities').all()).toEqual([
      { user_id: 'u1', provider: 'local', subject: 'u1', created_at: T },
    ]);
  });

  it('gives a new account the least role unless it says otherwise', () => {
    migrated();
    db.prepare(
      `INSERT INTO users (id, username, password_hash, created_at) VALUES ('u2', 'ada', 'h', ?)`,
    ).run(T);
    expect(db.prepare(`SELECT role FROM users WHERE id = 'u2'`).get()).toEqual({ role: 'viewer' });
  });

  it('allows one account per provider and subject, and drops identities with their account', () => {
    migrated();
    const add = db.prepare(
      `INSERT INTO user_identities (user_id, provider, subject, created_at) VALUES ('u1', ?, ?, ?)`,
    );
    add.run('oidc', 'sub-1', T);
    expect(() => add.run('oidc', 'sub-1', T)).toThrow(/UNIQUE/);
    db.prepare(`DELETE FROM api_tokens`).run();
    db.prepare(`DELETE FROM users WHERE id = 'u1'`).run();
    expect(db.prepare('SELECT COUNT(*) AS n FROM user_identities').get()).toEqual({ n: 0 });
  });

  it('adds libraries:write to the tokens that manage jobs, once', () => {
    migrated();
    const scopes = db.prepare('SELECT id, scopes FROM api_tokens ORDER BY id').all() as {
      id: string;
      scopes: string;
    }[];
    expect(scopes.map((r) => [r.id, JSON.parse(r.scopes)])).toEqual([
      ['t1', ['read', 'jobs:manage', 'libraries:write']],
      ['t2', ['read']],
      ['t3', ['jobs:manage', 'libraries:write']],
    ]);
  });
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrate } from '../migrate.ts';
import { closeDatabase, type Database, openDatabase } from '../open.ts';
import { migrations } from './index.ts';

const T = '2026-01-01T00:00:00.000Z';
const LATER = '2026-02-01T00:00:00.000Z';

describe('migration 0037', () => {
  let dir: string;
  let backupDir: string;
  let db: Database;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'transcoda-0037-'));
    backupDir = path.join(dir, 'backups');
    db = openDatabase(path.join(dir, 'app.sqlite'));
    migrate(db, migrations.slice(0, 36), { backupDir });
    db.prepare(
      `INSERT INTO users (id, username, password_hash, role, created_at) VALUES ('u1', 'robin', '', 'viewer', ?)`,
    ).run(T);
    db.prepare(
      `INSERT INTO user_links (token_hash, user_id, kind, created_at, expires_at) VALUES ('h1', 'u1', 'invite', ?, ?)`,
    ).run(T, LATER);
  });
  afterEach(() => {
    closeDatabase(db);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const migrated = () =>
    expect(migrate(db, migrations.slice(0, 37), { backupDir }).applied).toEqual([
      '0037_user_link_method',
    ]);

  it('keeps existing links as password links', () => {
    migrated();
    expect(db.prepare('SELECT token_hash, kind, method FROM user_links').all()).toEqual([
      { token_hash: 'h1', kind: 'invite', method: 'password' },
    ]);
  });

  it('stores single sign-on links and refuses any other method', () => {
    migrated();
    const add = db.prepare(
      `INSERT INTO user_links (token_hash, user_id, kind, created_at, expires_at, method) VALUES (?, 'u1', 'invite', ?, ?, ?)`,
    );
    add.run('h2', T, LATER, 'sso');
    expect(() => add.run('h3', T, LATER, 'email')).toThrow(/CHECK/);
  });
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrate } from '../migrate.ts';
import { closeDatabase, type Database, openDatabase } from '../open.ts';
import { migrations } from './index.ts';

const T = '2026-01-01T00:00:00.000Z';
const LATER = '2026-02-01T00:00:00.000Z';
const ISSUER = 'https://sso.example.com';

describe('migration 0036', () => {
  let dir: string;
  let backupDir: string;
  let db: Database;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'transcoda-0036-'));
    backupDir = path.join(dir, 'backups');
    db = openDatabase(path.join(dir, 'app.sqlite'));
    migrate(db, migrations.slice(0, 35), { backupDir });
    const user = db.prepare(
      `INSERT INTO users (id, username, password_hash, role, created_at) VALUES (?, ?, 'h', 'admin', ?)`,
    );
    user.run('u1', 'robin', T);
    user.run('u2', 'sam', T);
    db.prepare(
      `INSERT INTO user_identities (user_id, provider, subject, created_at) VALUES ('u1', 'local', 'u1', ?)`,
    ).run(T);
    db.prepare(
      `INSERT INTO sessions (id_hash, user_id, created_at, last_seen_at, expires_at) VALUES ('s1', 'u1', ?, ?, ?)`,
    ).run(T, T, LATER);
  });
  afterEach(() => {
    closeDatabase(db);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const migrated = () =>
    expect(migrate(db, migrations.slice(0, 36), { backupDir }).applied).toEqual([
      '0036_oidc_identities',
    ]);

  it('keeps existing rows as local identities, manual roles and local sessions', () => {
    migrated();
    expect(db.prepare('SELECT * FROM user_identities').all()).toEqual([
      {
        user_id: 'u1',
        provider: 'local',
        subject: 'u1',
        created_at: T,
        issuer: null,
        last_used_at: null,
      },
    ]);
    expect(db.prepare('SELECT id, role_source FROM users ORDER BY id').all()).toEqual([
      { id: 'u1', role_source: 'manual' },
      { id: 'u2', role_source: 'manual' },
    ]);
    expect(db.prepare('SELECT id_hash, method FROM sessions').all()).toEqual([
      { id_hash: 's1', method: 'local' },
    ]);
  });

  it('stores an SSO identity by issuer and subject, one per account', () => {
    migrated();
    const add = db.prepare(
      `INSERT INTO user_identities (user_id, provider, subject, issuer, created_at)
       VALUES (?, 'oidc', ?, ?, ?)`,
    );
    add.run('u1', 'sub-1', ISSUER, T);
    // The same subject can't belong to a second account.
    expect(() => add.run('u2', 'sub-1', ISSUER, T)).toThrow(/UNIQUE/);
    // An account has one SSO link.
    expect(() => add.run('u1', 'sub-2', ISSUER, T)).toThrow(/UNIQUE/);
    add.run('u2', 'sub-2', ISSUER, T);
    db.prepare(`DELETE FROM users WHERE id = 'u2'`).run();
    expect(db.prepare(`SELECT user_id FROM user_identities WHERE provider = 'oidc'`).all()).toEqual(
      [{ user_id: 'u1' }],
    );
  });
});

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openLinkFor } from '../auth/accounts.ts';
import { migrate } from '../db/migrate.ts';
import { migrations } from '../db/migrations/index.ts';
import { closeDatabase, type Database, openDatabase } from '../db/open.ts';
import { insertToken, listTokens } from '../db/repos/tokens.ts';
import {
  createInvitedUser,
  createUser,
  findAccount,
  findAccountByUsername,
  setDisabledAt,
} from '../db/repos/users.ts';
import { createTestDb } from '../db/testing.ts';
import { parseResetAdminArgs, resetAdmin, runResetAdmin } from './reset-admin.ts';

const now = new Date('2026-04-01T08:00:00.000Z');

describe('parseResetAdminArgs', () => {
  it('takes a user name, an optional --make-admin and an optional --revoke-tokens', () => {
    expect(parseResetAdminArgs(['--reset-admin', 'robin'])).toEqual({
      username: 'robin',
      makeAdmin: false,
      revokeTokens: false,
    });
    expect(parseResetAdminArgs(['--make-admin', '--reset-admin', 'robin'])).toEqual({
      username: 'robin',
      makeAdmin: true,
      revokeTokens: false,
    });
    expect(parseResetAdminArgs(['--reset-admin', 'robin', '--revoke-tokens'])).toEqual({
      username: 'robin',
      makeAdmin: false,
      revokeTokens: true,
    });
    expect(parseResetAdminArgs(['--reset-admin'])).toHaveProperty('error');
    expect(parseResetAdminArgs(['--reset-admin', '--make-admin'])).toHaveProperty('error');
    expect(parseResetAdminArgs(['--reset-admin', 'robin', '--force'])).toHaveProperty('error');
  });
});

describe('resetAdmin', () => {
  let db: Database;
  beforeEach(() => {
    db = createTestDb();
  });
  afterEach(() => db.close());

  const tokenIn = (lines: string[]) => /tcl_[A-Za-z0-9_-]{43}/.exec(lines.join('\n'))?.[0] ?? '';

  it('prints a reset link on the public URL that works once and leaves the account as it was', () => {
    const robin = createUser(db, { username: 'robin', passwordHash: 'h', role: 'admin' }, now);
    const r = resetAdmin(
      db,
      { username: 'ROBIN', makeAdmin: false },
      { now, publicUrl: 'https://tc.example.net' },
    );
    expect(r.code).toBe(0);
    const token = tokenIn(r.out);
    expect(r.out[0]).toBe(
      'Password reset link for "robin". It works once and expires 2026-04-08T08:00:00.000Z.',
    );
    expect(r.out).toContain(`https://tc.example.net/invite#${token}`);
    expect(openLinkFor(db, token, now)?.link.kind).toBe('reset');
    expect(findAccount(db, robin.id)).toMatchObject({ user: { role: 'admin' }, disabledAt: null });
    const entry = db.prepare('SELECT * FROM audit_log').get() as Record<string, unknown>;
    expect(entry).toMatchObject({
      action: 'user.reset_via_cli',
      actor_kind: 'system',
      target_name: 'robin',
      details: '{"kind":"reset","restoredAdmin":false}',
    });
    expect(JSON.stringify(entry)).not.toContain(token);
    // Without --revoke-tokens the tokens keep working, and the output says how to revoke them.
    expect(r.out.join('\n')).toMatch(/API tokens keep working.*--revoke-tokens/);
  });

  it("with --revoke-tokens revokes the account's API tokens now, and records it", () => {
    const robin = createUser(db, { username: 'robin', passwordHash: 'h', role: 'admin' }, now);
    const sam = createUser(db, { username: 'sam', passwordHash: 'h', role: 'operator' }, now);
    const token = (id: string, userId: string) =>
      insertToken(db, {
        id,
        userId,
        name: id,
        tokenHash: `hash-${id}`,
        scopes: ['read'],
        createdAt: now.toISOString(),
        expiresAt: null,
        lastUsedAt: null,
        revokedAt: null,
      });
    token('t1', robin.id);
    token('t2', robin.id);
    token('t3', sam.id);
    const r = resetAdmin(
      db,
      { username: 'robin', makeAdmin: false, revokeTokens: true },
      { now, publicUrl: null },
    );
    expect(r.code).toBe(0);
    expect(r.out).toContain('Revoked 2 API tokens of "robin".');
    expect(listTokens(db, robin.id).map((t) => t.revokedAt)).toEqual([
      now.toISOString(),
      now.toISOString(),
    ]);
    expect(listTokens(db, sam.id)[0]?.revokedAt).toBeNull();
    const actions = db
      .prepare('SELECT action, actor_kind, details FROM audit_log ORDER BY id')
      .all() as Record<string, unknown>[];
    expect(actions).toEqual([
      expect.objectContaining({ action: 'user.reset_via_cli' }),
      {
        action: 'user.tokens_revoked',
        actor_kind: 'system',
        details: '{"count":2,"reason":"reset_via_cli"}',
      },
    ]);
  });

  it('prints the path when the public URL is not known', () => {
    createUser(db, { username: 'robin', passwordHash: 'h', role: 'admin' }, now);
    const r = resetAdmin(db, { username: 'robin', makeAdmin: false }, { now, publicUrl: null });
    expect(r.out.join('\n')).toMatch(/TRANSCODA_PUBLIC_URL is not set/);
    expect(r.out).toContain(`/invite#${tokenIn(r.out)}`);
  });

  it('changes a disabled or demoted account only with --make-admin', () => {
    const sam = createUser(db, { username: 'sam', passwordHash: 'h', role: 'viewer' }, now);
    const note = resetAdmin(db, { username: 'sam', makeAdmin: false }, { now, publicUrl: null });
    expect(note.code).toBe(0);
    expect(note.err.join(' ')).toMatch(/Viewer role, not Admin/);
    expect(findAccount(db, sam.id)?.user.role).toBe('viewer');

    setDisabledAt(db, sam.id, now.toISOString());
    const refused = resetAdmin(db, { username: 'sam', makeAdmin: false }, { now, publicUrl: null });
    expect(refused).toMatchObject({ code: 1, out: [] });
    expect(refused.err.join(' ')).toMatch(/disabled.*--make-admin/);

    const restored = resetAdmin(db, { username: 'sam', makeAdmin: true }, { now, publicUrl: null });
    expect(restored.code).toBe(0);
    expect(restored.out[0]).toMatch(/now an enabled admin/);
    expect(findAccount(db, sam.id)).toMatchObject({ user: { role: 'admin' }, disabledAt: null });
    expect(openLinkFor(db, tokenIn(restored.out), now)).not.toBeNull();
  });

  it('gives an invited account an invite link, and names the accounts when the name is unknown', () => {
    createInvitedUser(db, { username: 'kai', role: 'admin' }, now);
    const r = resetAdmin(db, { username: 'kai', makeAdmin: false }, { now, publicUrl: null });
    expect(r.out[0]).toMatch(/^Invite link for "kai"/);
    const unknown = resetAdmin(
      db,
      { username: 'nobody', makeAdmin: false },
      { now, publicUrl: null },
    );
    expect(unknown).toMatchObject({ code: 1, out: [] });
    expect(unknown.err).toEqual(['No account is named "nobody".', 'Accounts: kai']);
  });
});

describe('runResetAdmin', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'transcoda-reset-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function run(argv: string[], env: NodeJS.ProcessEnv = {}) {
    const out: string[] = [];
    const err: string[] = [];
    const code = runResetAdmin(
      argv,
      { TRANSCODA_CONFIG_DIR: join(dir, 'config'), ...env },
      { out: (l) => out.push(l), err: (l) => err.push(l) },
    );
    return { code, out, err };
  }

  it('refuses bad arguments (2) and a server that has no database yet (1)', () => {
    expect(run(['--reset-admin']).code).toBe(2);
    const none = run(['--reset-admin', 'robin']);
    expect(none.code).toBe(1);
    expect(none.err[0]).toMatch(/^No database at /);
  });

  it("works on the server's database, beside the running server", () => {
    mkdirSync(join(dir, 'config'));
    const db = openDatabase(join(dir, 'config', 'transcoda.sqlite'));
    migrate(db, migrations, { backupDir: join(dir, 'config', 'backups') });
    createUser(db, { username: 'robin', passwordHash: 'h', role: 'admin' }, now);
    const r = run(['--reset-admin', 'robin'], {
      TRANSCODA_PUBLIC_URL: 'https://tc.example.net',
    });
    expect(r.code).toBe(0);
    expect(r.out[1]).toMatch(/^https:\/\/tc\.example\.net\/invite#tcl_/);
    expect(findAccountByUsername(db, 'robin')).not.toBeNull();
    expect(db.prepare('SELECT COUNT(*) AS n FROM user_links').get()).toEqual({ n: 1 });
    closeDatabase(db);
  });
});

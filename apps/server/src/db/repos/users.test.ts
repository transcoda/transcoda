import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '../open.ts';
import { createTestDb } from '../testing.ts';
import { findSession, insertSession } from './sessions.ts';
import { findTokenByHash, insertToken } from './tokens.ts';
import {
  addIdentity,
  countActiveAdmins,
  countUsers,
  createInvitedUser,
  createUser,
  findAccount,
  findOidcIdentity,
  findUserById,
  findUserByUsername,
  findUserIdByOidcIdentity,
  getSeenVersion,
  removeOidcIdentity,
  setSeenVersion,
  touchOidcIdentity,
} from './users.ts';

const now = new Date('2026-01-01T00:00:00.000Z');
const later = (ms: number) => new Date(now.getTime() + ms).toISOString();

describe('users', () => {
  let db: Database;
  beforeEach(() => {
    db = createTestDb();
  });
  afterEach(() => {
    db.close();
  });

  it('createUser then findUserByUsername is case-insensitive', () => {
    const u = createUser(db, { username: 'admin', passwordHash: 'h', role: 'admin' }, now);
    expect(countUsers(db)).toBe(1);
    expect(findUserByUsername(db, 'Admin')?.id).toBe(u.id);
    expect(findUserById(db, u.id)).toEqual({
      id: u.id,
      username: 'admin',
      role: 'admin',
      createdAt: now.toISOString(),
    });
  });

  it('duplicate username throws', () => {
    createUser(db, { username: 'admin', passwordHash: 'h', role: 'admin' }, now);
    expect(() =>
      createUser(db, { username: 'ADMIN', passwordHash: 'h', role: 'admin' }, now),
    ).toThrow(expect.objectContaining({ code: 'SQLITE_CONSTRAINT_UNIQUE' }));
  });

  it('deleting a user cascades sessions and tokens', () => {
    const u = createUser(db, { username: 'a', passwordHash: 'h', role: 'admin' }, now);
    insertSession(db, { idHash: 's1', userId: u.id, now, expiresAt: later(1000) });
    insertToken(db, {
      id: 't1',
      userId: u.id,
      name: 'n',
      tokenHash: 'th',
      scopes: ['read'],
      createdAt: now.toISOString(),
      expiresAt: null,
      lastUsedAt: null,
      revokedAt: null,
    });
    db.prepare('DELETE FROM users WHERE id = ?').run(u.id);
    expect(findSession(db, 's1')).toBeNull();
    expect(findTokenByHash(db, 'th')).toBeNull();
  });

  it('keeps the seen version per person; unset reads null', () => {
    const a = createUser(db, { username: 'a', passwordHash: 'h', role: 'admin' }, now);
    const b = createUser(db, { username: 'b', passwordHash: 'h', role: 'admin' }, now);
    expect(getSeenVersion(db, a.id)).toBeNull();
    setSeenVersion(db, a.id, '0.10.0');
    expect(getSeenVersion(db, a.id)).toBe('0.10.0');
    expect(getSeenVersion(db, b.id)).toBeNull();
    expect(getSeenVersion(db, 'nobody')).toBeNull();
  });

  describe('SSO identities', () => {
    const ISSUER = 'https://sso.example.com';

    it('finds an account by issuer and subject only', () => {
      const u = createUser(db, { username: 'a', passwordHash: 'h', role: 'admin' }, now);
      expect(findOidcIdentity(db, u.id)).toBeNull();
      addIdentity(db, u.id, 'oidc', 'sub-1', now, ISSUER);
      expect(findUserIdByOidcIdentity(db, ISSUER, 'sub-1')).toBe(u.id);
      expect(findUserIdByOidcIdentity(db, 'https://other.example.com', 'sub-1')).toBeNull();
      expect(findUserIdByOidcIdentity(db, ISSUER, 'sub-2')).toBeNull();
      // The local identity's subject is the user id; it never matches as an SSO subject.
      expect(findUserIdByOidcIdentity(db, ISSUER, u.id)).toBeNull();
      expect(findAccount(db, u.id)?.providers).toEqual(['local', 'oidc']);
      expect(findAccount(db, u.id)?.roleSource).toBe('manual');
    });

    it('keeps when it was last used, and removes it', () => {
      const u = createUser(db, { username: 'a', passwordHash: 'h', role: 'admin' }, now);
      addIdentity(db, u.id, 'oidc', 'sub-1', now, ISSUER);
      touchOidcIdentity(db, u.id, new Date(later(5000)));
      expect(findOidcIdentity(db, u.id)).toEqual({
        issuer: ISSUER,
        subject: 'sub-1',
        createdAt: now.toISOString(),
        lastUsedAt: later(5000),
      });
      expect(removeOidcIdentity(db, u.id)).toBe(true);
      expect(removeOidcIdentity(db, u.id)).toBe(false);
      expect(findUserIdByOidcIdentity(db, ISSUER, 'sub-1')).toBeNull();
    });

    it('refuses a subject that belongs to another account, and a second link', () => {
      const a = createUser(db, { username: 'a', passwordHash: 'h', role: 'admin' }, now);
      const b = createUser(db, { username: 'b', passwordHash: 'h', role: 'admin' }, now);
      addIdentity(db, a.id, 'oidc', 'sub-1', now, ISSUER);
      expect(() => addIdentity(db, b.id, 'oidc', 'sub-1', now, ISSUER)).toThrow(
        expect.objectContaining({ code: 'SQLITE_CONSTRAINT_PRIMARYKEY' }),
      );
      expect(() => addIdentity(db, a.id, 'oidc', 'sub-2', now, ISSUER)).toThrow(
        expect.objectContaining({ code: 'SQLITE_CONSTRAINT_UNIQUE' }),
      );
    });

    it('counts an admin who signs in only with SSO', () => {
      const u = createInvitedUser(db, { username: 'a', role: 'admin' }, now);
      expect(countActiveAdmins(db)).toBe(0);
      addIdentity(db, u.id, 'oidc', 'sub-1', now, ISSUER);
      expect(countActiveAdmins(db)).toBe(1);
    });
  });
});

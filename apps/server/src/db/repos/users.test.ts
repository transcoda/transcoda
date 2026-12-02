import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '../open.ts';
import { createTestDb } from '../testing.ts';
import { findSession, insertSession } from './sessions.ts';
import { findTokenByHash, insertToken } from './tokens.ts';
import {
  countUsers,
  createUser,
  findUserById,
  findUserByUsername,
  getSeenVersion,
  setSeenVersion,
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
});

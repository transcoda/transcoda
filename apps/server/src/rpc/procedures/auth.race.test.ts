import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestApp } from '../../app/testing/app.ts';
import { asSession, CREDS, login, ORIGIN, send } from '../../app/testing/http.ts';
import { findUserByUsername, updatePasswordHash } from '../../db/repos/users.ts';

// A hook that runs while a password is being verified: the await a concurrent reset can land in.
const during = vi.hoisted(() => ({ verify: null as (() => void) | null }));

vi.mock('../../auth/password.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../auth/password.ts')>();
  return {
    ...real,
    verifyPassword: async (password: string, stored: string) => {
      const ok = await real.verifyPassword(password, stored);
      const hook = during.verify;
      during.verify = null;
      hook?.();
      return ok;
    },
  };
});

describe('a password reset during a slow sign-in', () => {
  beforeEach(() => {
    during.verify = null;
  });

  it('a sign-in with the old password that was mid-verify gets no session', async () => {
    const t = createTestApp();
    await login(t);
    const admin = findUserByUsername(t.db, 'admin');
    during.verify = () => updatePasswordHash(t.db, admin?.id ?? '', 'a-hash-set-by-a-reset');
    const res = await send(t, 'POST', '/auth/login', { body: CREDS, headers: { origin: ORIGIN } });
    expect(res.status).toBe(401);
    expect(res.headers.getSetCookie()).toEqual([]);
    expect(findUserByUsername(t.db, 'admin')?.passwordHash).toBe('a-hash-set-by-a-reset');
  });

  it('a password change that was mid-verify does not overwrite the reset', async () => {
    const t = createTestApp();
    const s = await login(t);
    const admin = findUserByUsername(t.db, 'admin');
    during.verify = () => updatePasswordHash(t.db, admin?.id ?? '', 'a-hash-set-by-a-reset');
    const res = await send(t, 'POST', '/auth/password', {
      body: { currentPassword: CREDS.password, newPassword: 'a-new-long-passphrase' },
      headers: asSession(s, true),
    });
    expect(res.status).toBe(401);
    expect(findUserByUsername(t.db, 'admin')?.passwordHash).toBe('a-hash-set-by-a-reset');
  });

  it('without a reset, both still work', async () => {
    const t = createTestApp();
    await login(t);
    const res = await send(t, 'POST', '/auth/login', { body: CREDS, headers: { origin: ORIGIN } });
    expect(res.status).toBe(200);
  });
});

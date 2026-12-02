import type { ManagedUser, UserLinkIssued } from '@transcoda/contract';
import { describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../../app/testing/app.ts';
import {
  asSession,
  bearer,
  createToken,
  login,
  type Session,
  secondUser,
  send,
} from '../../app/testing/http.ts';
import { findUserByUsername } from '../../db/repos/users.ts';

async function admin(): Promise<{ t: TestApp; s: Session }> {
  const t = createTestApp();
  return { t, s: await login(t) };
}

const get = (t: TestApp, s: Session, path: string) =>
  send(t, 'GET', path, { headers: asSession(s, false) });
const post = (t: TestApp, s: Session, path: string, body: unknown = {}) =>
  send(t, 'POST', path, { body, headers: asSession(s, true) });
const put = (t: TestApp, s: Session, path: string, body: unknown) =>
  send(t, 'PUT', path, { body, headers: asSession(s, true) });

async function invite(t: TestApp, s: Session, username: string, role = 'viewer') {
  const res = await post(t, s, '/users', { username, role });
  expect(res.status).toBe(200);
  return (await res.json()) as UserLinkIssued;
}

const auditOf = (t: TestApp, action: string) =>
  t.db
    .prepare('SELECT actor_name, target_name, details FROM audit_log WHERE action = ? ORDER BY id')
    .all(action) as { actor_name: string; target_name: string; details: string }[];

describe('users procedures', () => {
  it('an admin invites a user: an account with the role, no password yet, and a link shown once', async () => {
    const { t, s } = await admin();
    const out = await invite(t, s, 'sam', 'operator');
    expect(out.user).toMatchObject({
      username: 'sam',
      role: 'operator',
      status: 'invited',
      signInMethods: [],
      lastSignInAt: null,
      link: { kind: 'invite', expiresAt: '2026-01-08T00:00:00.000Z' },
    });
    expect(out.link.token).toMatch(/^tcl_[A-Za-z0-9_-]{43}$/);
    expect(out.link.path).toBe(`/invite#${out.link.token}`);

    const list = (await (await get(t, s, '/users')).json()) as ManagedUser[];
    expect(list.map((u) => [u.username, u.role, u.status])).toEqual([
      ['admin', 'admin', 'active'],
      ['sam', 'operator', 'invited'],
    ]);
    // The secret is never listed again, nor stored.
    expect(JSON.stringify(list)).not.toContain(out.link.token);
    expect(JSON.stringify(t.db.prepare('SELECT * FROM user_links').all())).not.toContain(
      out.link.token,
    );
    expect(auditOf(t, 'user.invited')).toEqual([
      { actor_name: 'admin', target_name: 'sam', details: '{"role":"operator"}' },
    ]);
    // An invited account can't sign in with any password before it chose one.
    const res = await send(t, 'POST', '/auth/login', {
      body: { username: 'sam', password: 'x'.repeat(12) },
    });
    expect(res.status).toBe(401);
  });

  it('refuses a name another account has, whatever its case', async () => {
    const { t, s } = await admin();
    await invite(t, s, 'sam');
    for (const username of ['SAM', 'Admin']) {
      const res = await post(t, s, '/users', { username, role: 'viewer' });
      expect(res.status).toBe(409);
      expect(((await res.json()) as { code: string }).code).toBe('USERNAME_TAKEN');
    }
    const bad = await post(t, s, '/users', { username: 'sam smith', role: 'viewer' });
    expect(bad.status).toBe(400);
  });

  it('a new link replaces the old one: an invite while there is no password, else a reset', async () => {
    const { t, s } = await admin();
    const first = await invite(t, s, 'sam');
    const again = await post(t, s, `/users/${first.user.id}/link`);
    const second = (await again.json()) as UserLinkIssued;
    expect(second.link.kind).toBe('invite');
    expect(second.link.token).not.toBe(first.link.token);
    const old = await send(t, 'POST', '/auth/link/check', { body: { token: first.link.token } });
    expect(old.status).toBe(410);

    const kai = findUserByUsername(t.db, 'admin');
    const reset = (await (await post(t, s, `/users/${kai?.id}/link`)).json()) as UserLinkIssued;
    expect(reset.link.kind).toBe('reset');
    expect(auditOf(t, 'user.link_issued').map((e) => JSON.parse(e.details))).toEqual([
      { kind: 'invite', revokeTokens: false },
      { kind: 'reset', revokeTokens: false },
    ]);
    expect((await post(t, s, '/users/nobody/link')).status).toBe(404);
  });

  it('the links an admin issued stop working once that admin is disabled or demoted', async () => {
    const { t, s } = await admin();
    const kai = await secondUser(t, 'admin', 'kai');
    const lee = await secondUser(t, 'admin', 'lee');
    const issue = async (by: Session, body: unknown, path = '/users') =>
      ((await (await post(t, by, path, body)).json()) as UserLinkIssued).link.token;
    const works = async (token: string) =>
      (await send(t, 'POST', '/auth/link/check', { body: { token } })).status;
    const target = findUserByUsername(t.db, 'admin');

    // kai keeps an admin invite and a reset link for another admin, then is disabled.
    const kaiInvite = await issue(kai, { username: 'ash', role: 'admin' });
    const kaiReset = await issue(kai, {}, `/users/${target?.id}/link`);
    const kaiId = findUserByUsername(t.db, 'kai')?.id;
    expect((await post(t, s, `/users/${kaiId}/disable`)).status).toBe(200);
    expect(await works(kaiInvite)).toBe(410);
    expect(await works(kaiReset)).toBe(410);

    // lee's invite ends when lee is given a role that can't manage users.
    const leeInvite = await issue(lee, { username: 'max', role: 'viewer' });
    const leeId = findUserByUsername(t.db, 'lee')?.id;
    expect(await works(leeInvite)).toBe(200);
    expect((await put(t, s, `/users/${leeId}/role`, { role: 'operator' })).status).toBe(200);
    expect(await works(leeInvite)).toBe(410);
  });

  it('changes a role, which narrows the account at once', async () => {
    const { t, s } = await admin();
    const kai = await secondUser(t, 'operator', 'kai');
    const id = findUserByUsername(t.db, 'kai')?.id;
    const res = await put(t, s, `/users/${id}/role`, { role: 'viewer' });
    expect(res.status).toBe(200);
    expect(((await res.json()) as ManagedUser).role).toBe('viewer');
    const me = (await (await get(t, kai, '/auth/me')).json()) as { permissions: string[] };
    expect(me.permissions).toEqual(['read', 'metrics']);
    expect(auditOf(t, 'user.role_changed').map((e) => JSON.parse(e.details))).toEqual([
      { from: 'operator', to: 'viewer' },
    ]);
    // The same role again changes and records nothing.
    await put(t, s, `/users/${id}/role`, { role: 'viewer' });
    expect(auditOf(t, 'user.role_changed')).toHaveLength(1);
  });

  it('disables an account: its sessions end and its tokens stop; enabling lets it back in', async () => {
    const { t, s } = await admin();
    const kai = await secondUser(t, 'operator', 'kai');
    const token = await createToken(t, kai, { name: 'ha', scopes: ['read'] });
    const id = findUserByUsername(t.db, 'kai')?.id;
    const res = await post(t, s, `/users/${id}/disable`);
    expect(((await res.json()) as ManagedUser).status).toBe('disabled');
    const after = (await (await get(t, kai, '/auth/me')).json()) as { user: unknown };
    expect(after.user).toBeNull();
    expect((await send(t, 'GET', '/jobs', { headers: bearer(token.token) })).status).toBe(401);
    // The link can't be issued for a disabled account.
    const link = await post(t, s, `/users/${id}/link`);
    expect(((await link.json()) as { code: string }).code).toBe('USER_DISABLED');

    const back = await post(t, s, `/users/${id}/enable`);
    expect(((await back.json()) as ManagedUser).status).toBe('active');
    expect((await send(t, 'GET', '/jobs', { headers: bearer(token.token) })).status).toBe(200);
    expect(auditOf(t, 'user.disabled')).toHaveLength(1);
    expect(auditOf(t, 'user.enabled')).toHaveLength(1);
  });

  it('an admin changes neither their own role nor disables themselves; the last admin stays', async () => {
    const { t, s } = await admin();
    const id = findUserByUsername(t.db, 'admin')?.id;
    for (const res of [
      await put(t, s, `/users/${id}/role`, { role: 'viewer' }),
      await post(t, s, `/users/${id}/disable`),
    ]) {
      expect(res.status).toBe(403);
      expect(((await res.json()) as { message: string }).message).toMatch(/your own/);
    }
    // With a second admin, each may change the other. The last-admin rule itself (a race, or the
    // reset command) is in accounts.test.ts: an admin's session always leaves its own admin.
    await secondUser(t, 'admin', 'kai');
    const kaiId = findUserByUsername(t.db, 'kai')?.id;
    expect((await put(t, s, `/users/${kaiId}/role`, { role: 'editor' })).status).toBe(200);
  });

  it('is an admin session only: other roles, API tokens and requests without CSRF are refused', async () => {
    const { t, s } = await admin();
    const editor = await secondUser(t, 'editor', 'kai');
    expect((await get(t, editor, '/users')).status).toBe(403);
    expect(((await (await get(t, editor, '/users')).json()) as { message: string }).message).toBe(
      'Needs an admin',
    );
    const token = await createToken(t, s, {
      name: 'all',
      scopes: ['read', 'audit:read', 'libraries:write'],
    });
    const viaToken = await send(t, 'GET', '/users', { headers: bearer(token.token) });
    expect(viaToken.status).toBe(403);
    expect(((await viaToken.json()) as { message: string }).message).toBe(
      'Users are managed in the UI',
    );
    const noCsrf = await send(t, 'POST', '/users', {
      body: { username: 'sam', role: 'viewer' },
      headers: asSession(s, false),
    });
    expect(noCsrf.status).toBe(403);
    expect(((await noCsrf.json()) as { code: string }).code).toBe('CSRF_FAILED');
    expect(findUserByUsername(t.db, 'sam')).toBeNull();
  });
});

import { permissionsOf } from '@transcoda/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../app/testing/app.ts';
import {
  asSession,
  bearer,
  createToken,
  login,
  type Session,
  secondUser,
  send,
} from '../app/testing/http.ts';

const json = (res: Response) => res.json() as Promise<Record<string, unknown>>;

/** Sets a user's role in place, as an admin changing it would (phase B). */
const setRole = (t: TestApp, username: string, role: string) =>
  t.db.prepare('UPDATE users SET role = ? WHERE username = ?').run(role, username);

describe('roles: a session may do what its role grants', () => {
  let t: TestApp;
  let admin: Session;
  beforeEach(async () => {
    t = createTestApp();
    admin = await login(t);
  });
  afterEach(() => t.close());

  it('auth.me names the role and its permissions', async () => {
    const viewer = await secondUser(t, 'viewer', 'ada');
    const me = await json(await send(t, 'GET', '/auth/me', { headers: asSession(viewer, false) }));
    expect(me.user).toMatchObject({ username: 'ada', role: 'viewer' });
    expect(me.permissions).toEqual(['read', 'metrics']);
    const own = await json(await send(t, 'GET', '/auth/me', { headers: asSession(admin, false) }));
    expect(own.user).toMatchObject({ role: 'admin' });
    expect(own.permissions).toEqual(permissionsOf('admin'));
  });

  it('a viewer reads but changes nothing, and is told what it needs', async () => {
    const viewer = await secondUser(t, 'viewer', 'ada');
    expect((await send(t, 'GET', '/workflows', { headers: asSession(viewer, false) })).status).toBe(
      200,
    );
    const pause = await send(t, 'POST', '/queue/pause', { headers: asSession(viewer, true) });
    expect(pause.status).toBe(403);
    expect(await json(pause)).toMatchObject({
      code: 'FORBIDDEN',
      message: 'Needs the "jobs:manage" permission',
    });
    const settings = await send(t, 'PATCH', '/settings', {
      body: { serverName: 'Den' },
      headers: asSession(viewer, true),
    });
    expect(settings.status).toBe(403);
    expect(await json(settings)).toMatchObject({ code: 'FORBIDDEN', message: 'Needs an admin' });
    const audit = await send(t, 'GET', '/audit', { headers: asSession(viewer, false) });
    expect(await json(audit)).toMatchObject({ code: 'FORBIDDEN', message: 'Needs an admin' });
  });

  it('an operator manages the queue; an editor writes workflows but only an admin activates', async () => {
    const operator = await secondUser(t, 'operator', 'ada');
    expect(
      (await send(t, 'POST', '/queue/pause', { headers: asSession(operator, true) })).status,
    ).toBe(200);
    const body = { name: 'Shrink', kind: 'workflow' };
    const refused = await send(t, 'POST', '/workflows', {
      body,
      headers: asSession(operator, true),
    });
    expect(refused.status).toBe(403);

    const editor = await secondUser(t, 'editor', 'finch');
    const created = await send(t, 'POST', '/workflows', { body, headers: asSession(editor, true) });
    expect(created.status).toBe(200);
    const { id } = (await created.json()) as { id: string };
    const activate = await send(t, 'POST', `/workflows/${id}/activate`, {
      body: { version: 1, confirm: true },
      headers: asSession(editor, true),
    });
    expect(activate.status).toBe(403);
    expect(await json(activate)).toMatchObject({ message: 'Needs an admin' });
  });

  it('deleting an active workflow stops it like deactivating: an admin session only', async () => {
    const editor = await secondUser(t, 'editor', 'finch');
    const create = async (active: boolean) => {
      const res = await send(t, 'POST', '/workflows', {
        body: { name: `Shrink ${Math.random()}`, kind: 'workflow' },
        headers: asSession(admin, true),
      });
      const { id } = (await res.json()) as { id: string };
      if (active) {
        t.db
          .prepare(
            `UPDATE workflows SET active_version = 1, activated_at = '2026-01-01',
               activated_by = (SELECT id FROM users WHERE username = 'admin') WHERE id = ?`,
          )
          .run(id);
      }
      return id;
    };
    const remove = (id: string, headers: Record<string, string>) =>
      send(t, 'DELETE', `/workflows/${id}`, { headers });
    const id = await create(true);
    const refused = await remove(id, asSession(editor, true));
    expect(refused.status).toBe(403);
    expect(await json(refused)).toMatchObject({
      code: 'FORBIDDEN',
      message: 'This workflow is active. Deactivate it first, or ask an admin',
    });
    const scopes = ['read', 'workflows:write'] as const;
    const { token: editorToken } = await createToken(t, editor, { name: 'e', scopes: [...scopes] });
    expect((await remove(id, bearer(editorToken))).status).toBe(403);
    const { token: adminToken } = await createToken(t, admin, { name: 'a', scopes: [...scopes] });
    expect((await remove(id, bearer(adminToken))).status).toBe(403);
    expect((await remove(id, asSession(admin, true))).status).toBe(200);
    // An inactive workflow is the editor's to delete.
    const inactive = await create(false);
    expect((await remove(inactive, asSession(editor, true))).status).toBe(200);
  });

  it('a role the registry no longer knows reads as the least role', async () => {
    const odd = await secondUser(t, 'operator', 'ada');
    setRole(t, 'ada', 'owner');
    const me = await json(await send(t, 'GET', '/auth/me', { headers: asSession(odd, false) }));
    expect(me.user).toMatchObject({ role: 'viewer' });
    expect((await send(t, 'GET', '/workflows', { headers: asSession(odd, false) })).status).toBe(
      200,
    );
    expect((await send(t, 'POST', '/queue/pause', { headers: asSession(odd, true) })).status).toBe(
      403,
    );
  });

  it('a disabled account loses its session and its tokens at once', async () => {
    const { token } = await createToken(t, admin);
    t.db.prepare('UPDATE users SET disabled_at = ? WHERE username = ?').run('2026-01-01', 'admin');
    expect((await send(t, 'GET', '/workflows', { headers: asSession(admin, false) })).status).toBe(
      401,
    );
    expect((await send(t, 'GET', '/workflows', { headers: bearer(token) })).status).toBe(401);
  });
});

describe('roles: a token never goes beyond its owner', () => {
  let t: TestApp;
  beforeEach(() => {
    t = createTestApp();
  });
  afterEach(() => t.close());

  it('refuses a token with a scope the role does not grant, and offers the rest', async () => {
    await login(t);
    const viewer = await secondUser(t, 'viewer', 'ada');
    const res = await send(t, 'POST', '/tokens', {
      body: { name: 'ha', scopes: ['read', 'jobs:manage'] },
      headers: asSession(viewer, true),
    });
    expect(res.status).toBe(403);
    expect(await json(res)).toMatchObject({
      code: 'FORBIDDEN',
      message: `Your role can't give a token "jobs:manage"`,
    });
    await createToken(t, viewer, { name: 'ha', scopes: ['read', 'metrics'] });
  });

  it('narrows an existing token at once when its owner is demoted', async () => {
    const admin = await login(t);
    const { token } = await createToken(t, admin, {
      name: 'ha',
      scopes: ['read', 'jobs:manage'],
    });
    expect((await send(t, 'POST', '/queue/pause', { headers: bearer(token) })).status).toBe(200);
    setRole(t, 'admin', 'viewer');
    const refused = await send(t, 'POST', '/queue/pause', { headers: bearer(token) });
    expect(refused.status).toBe(403);
    expect(await json(refused)).toMatchObject({
      message: 'The token needs the "jobs:manage" scope',
    });
    expect((await send(t, 'GET', '/workflows', { headers: bearer(token) })).status).toBe(200);
    // The stored scopes stay: promoted again, the token is whole again.
    setRole(t, 'admin', 'admin');
    expect((await send(t, 'POST', '/queue/resume', { headers: bearer(token) })).status).toBe(200);
  });
});

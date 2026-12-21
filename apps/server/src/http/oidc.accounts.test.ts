import type {
  ManagedUser,
  MeOutput,
  UserLinkCheckOutput,
  UserLinkIssued,
  UsersSsoOutput,
} from '@transcoda/contract';
import { SSO_CALLBACK_PATH, SSO_START_PATH } from '@transcoda/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../app/testing/app.ts';
import {
  asSession,
  bearer,
  createToken,
  HOST,
  login,
  ORIGIN,
  type Session,
  secondUser,
  send,
} from '../app/testing/http.ts';
import { OIDC_COOKIE, SESSION_COOKIE } from '../auth/cookies.ts';
import { FakeIssuer, ISSUER, OIDC_CONFIG } from '../auth/oidc/testing.ts';
import { hashSessionId } from '../auth/sessions.ts';
import { findSession } from '../db/repos/sessions.ts';
import { addIdentity, findAccount, findOidcIdentity, hasIdentity } from '../db/repos/users.ts';
import { createLogger, type LogFields } from '../platform/logger.ts';
import type { RoleMap } from '../platform/oidc-config.ts';
import { Browser, location } from './testing.ts';

const PUBLIC_URL = 'https://transcoda.example.net';
const ROLE_MAP: RoleMap = {
  admin: ['tc-admins'],
  editor: ['tc-editors'],
  operator: ['tc-operators'],
  viewer: ['everyone'],
};

interface Harness {
  t: TestApp;
  issuer: FakeIssuer;
  admin: Session;
  logs: LogFields[];
}

let open: TestApp[] = [];
afterEach(() => {
  for (const t of open) t.close();
  open = [];
});

async function harness(
  opts: { roleMap?: RoleMap | null; autoCreate?: boolean; sso?: boolean } = {},
): Promise<Harness> {
  const issuer = await FakeIssuer.create();
  const logs: LogFields[] = [];
  const base = createLogger('test');
  const capture = (entry: LogFields) => {
    logs.push(entry);
  };
  const t = createTestApp({
    config: {
      oidc:
        opts.sso === false
          ? null
          : {
              ...OIDC_CONFIG,
              roleMap: opts.roleMap ?? null,
              autoCreate: opts.autoCreate ?? false,
            },
      publicUrl: PUBLIC_URL,
    },
    oidcFetch: issuer.fetch,
    log: { ...base, info: capture, warn: capture, error: capture },
  });
  open.push(t);
  const admin = await login(t);
  return { t, issuer, admin, logs };
}

type AuthorizeOptions = Parameters<FakeIssuer['authorize']>[1];

/** A sign-in from the sign-in page, through the provider and back. */
async function signIn(h: Harness, opts: AuthorizeOptions = {}, browser = new Browser()) {
  const start = await browser.get(h.t, `${SSO_START_PATH}?intent=signin`);
  const query = h.issuer.authorize(location(start), opts);
  const res = await browser.get(h.t, `${SSO_CALLBACK_PATH}?${query}`);
  return { res, browser };
}

/** Links `userId` to `sub` directly, as Settings → Account would. */
function linkTo(h: Harness, userId: string, sub: string) {
  addIdentity(h.t.db, userId, 'oidc', sub, h.t.clock.now(), ISSUER);
}

const idOf = (h: Harness, username: string) =>
  (h.t.db.prepare('SELECT id FROM users WHERE username = ?').get(username) as { id: string }).id;

const adminId = (h: Harness) => idOf(h, 'admin');

const audits = (h: Harness, action: string) =>
  (
    h.t.db
      .prepare(
        'SELECT actor_name, target_name, details FROM audit_log WHERE action = ? ORDER BY rowid',
      )
      .all(action) as { actor_name: string | null; target_name: string | null; details: string }[]
  ).map((r) => ({ ...r, details: JSON.parse(r.details) as Record<string, unknown> }));

const setSource = (h: Harness, id: string, source: 'manual' | 'idp') =>
  h.t.db.prepare('UPDATE users SET role_source = ? WHERE id = ?').run(source, id);

async function invite(h: Harness, body: Record<string, unknown>): Promise<UserLinkIssued> {
  const res = await send(h.t, 'POST', '/users', { body, headers: asSession(h.admin, true) });
  expect(res.status).toBe(200);
  return (await res.json()) as UserLinkIssued;
}

/** The invite page's "Sign in with …": the link's secret goes in the body, then to the provider. */
async function ssoInvite(h: Harness, browser: Browser, token: string): Promise<Response> {
  const res = await h.t.app.request('/api/v1/auth/link/sso', {
    method: 'POST',
    headers: {
      host: HOST,
      origin: ORIGIN,
      'content-type': 'application/json',
      cookie: browser.header(),
    },
    body: JSON.stringify({ token }),
  });
  return browser.take(res);
}

async function takeUpInvite(h: Harness, token: string, opts: AuthorizeOptions = {}) {
  const browser = new Browser();
  const started = await ssoInvite(h, browser, token);
  expect(started.status).toBe(200);
  const { url } = (await started.json()) as { url: string };
  const res = await browser.get(h.t, `${SSO_CALLBACK_PATH}?${h.issuer.authorize(url, opts)}`);
  return { res, browser };
}

const me = async (h: Harness, browser: Browser) =>
  (await (
    await send(h.t, 'GET', '/auth/me', {
      headers: { cookie: `${SESSION_COOKIE}=${browser.cookies.get(SESSION_COOKIE) ?? ''}` },
    })
  ).json()) as MeOutput;

describe('inviting with single sign-on', () => {
  it('binds the identity to the invited account, signs it in and uses the link up', async () => {
    const h = await harness();
    const { link, user } = await invite(h, { username: 'sam', role: 'editor', method: 'sso' });
    expect(link.method).toBe('sso');

    const check = await send(h.t, 'POST', '/auth/link/check', {
      body: { token: link.token },
      headers: { origin: ORIGIN },
    });
    expect((await check.json()) as UserLinkCheckOutput).toMatchObject({
      username: 'sam',
      method: 'sso',
      sso: { name: 'Home SSO' },
    });

    const browser = new Browser();
    const started = await ssoInvite(h, browser, link.token);
    const { url } = (await started.json()) as { url: string };
    // The secret never travels in a URL: not to the provider, not back.
    expect(url).not.toContain(link.token);
    expect(browser.cookies.has(OIDC_COOKIE)).toBe(true);
    const query = h.issuer.authorize(url, { sub: 'sam-sub' });
    expect(query.toString()).not.toContain(link.token);
    const res = await browser.get(h.t, `${SSO_CALLBACK_PATH}?${query}`);
    expect(location(res)).toBe('/');

    const session = findSession(h.t.db, hashSessionId(browser.cookies.get(SESSION_COOKIE) ?? ''));
    expect(session?.method).toBe('oidc');
    expect((await me(h, browser)).user).toMatchObject({ username: 'sam', role: 'editor' });
    expect(findOidcIdentity(h.t.db, user.id)).toMatchObject({ issuer: ISSUER, subject: 'sam-sub' });
    // No password: the admin chose single sign-on.
    expect(hasIdentity(h.t.db, user.id, 'local')).toBe(false);
    expect(audits(h, 'user.invite_used')).toEqual([
      { actor_name: 'sam', target_name: 'sam', details: { method: 'sso' } },
    ]);
    expect(audits(h, 'user.identity_linked').at(-1)?.details).toEqual({
      provider: 'oidc',
      via: 'link',
    });
    expect(audits(h, 'user.invited').at(-1)?.details).toEqual({ role: 'editor', method: 'sso' });

    // Used once: the page says so, and a later sign-in needs no link.
    expect((await ssoInvite(h, new Browser(), link.token)).status).toBe(410);
    expect(location((await signIn(h, { sub: 'sam-sub' })).res)).toBe('/');
  });

  it('never sets a password from a single sign-on link, nor signs in with a password link', async () => {
    const h = await harness();
    const sso = await invite(h, { username: 'sam', role: 'viewer', method: 'sso' });
    const accepted = await send(h.t, 'POST', '/auth/link', {
      body: { token: sso.link.token, password: 'a-long-enough-password' },
      headers: { origin: ORIGIN },
    });
    expect(accepted.status).toBe(410);

    const password = await invite(h, { username: 'kai', role: 'viewer' });
    expect(password.link.method).toBe('password');
    expect((await ssoInvite(h, new Browser(), password.link.token)).status).toBe(410);
  });

  it('refuses an identity another account has, and leaves the link usable', async () => {
    const h = await harness();
    linkTo(h, adminId(h), 'taken-sub');
    const { link, user } = await invite(h, { username: 'sam', role: 'viewer', method: 'sso' });
    const first = await takeUpInvite(h, link.token, { sub: 'taken-sub' });
    expect(location(first.res)).toBe('/login?sso=taken');
    expect(first.browser.cookies.has(SESSION_COOKIE)).toBe(false);
    expect(findOidcIdentity(h.t.db, user.id)).toBeNull();
    const again = await takeUpInvite(h, link.token, { sub: 'sam-sub' });
    expect(location(again.res)).toBe('/');
  });

  it('says the link is no longer valid when it was replaced meanwhile', async () => {
    const h = await harness();
    const { link, user } = await invite(h, { username: 'sam', role: 'viewer', method: 'sso' });
    const browser = new Browser();
    const { url } = (await (await ssoInvite(h, browser, link.token)).json()) as { url: string };
    // A new link while the person is at the provider: the old one stops working.
    await send(h.t, 'POST', `/users/${user.id}/link`, {
      body: { method: 'sso' },
      headers: asSession(h.admin, true),
    });
    const res = await browser.get(h.t, `${SSO_CALLBACK_PATH}?${h.issuer.authorize(url)}`);
    expect(location(res)).toBe('/login?sso=link_invalid');
  });

  it('offers single sign-on links only when single sign-on is set up', async () => {
    const h = await harness({ sso: false });
    const res = await send(h.t, 'POST', '/users', {
      body: { username: 'sam', role: 'viewer', method: 'sso' },
      headers: asSession(h.admin, true),
    });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { code: string }).code).toBe('SSO_UNAVAILABLE');
    const sso = (await (
      await send(h.t, 'GET', '/users/sso', { headers: asSession(h.admin, false) })
    ).json()) as UsersSsoOutput;
    expect(sso).toEqual({ provider: null, rolesFromGroups: false, autoCreate: false });
  });
});

describe('accounts at first sign-in', () => {
  it('makes none when it is off', async () => {
    const h = await harness({ roleMap: ROLE_MAP });
    const { res } = await signIn(h, { sub: 'new', claims: { groups: ['tc-editors'] } });
    expect(location(res)).toBe('/login?sso=no_account');
    expect((h.t.db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n).toBe(1);
  });

  it('makes an account with the role the groups give, found again by its identity only', async () => {
    const h = await harness({ roleMap: ROLE_MAP, autoCreate: true });
    const { res, browser } = await signIn(h, {
      sub: 'lee-sub',
      claims: {
        preferred_username: 'lee',
        email: 'lee@example.com',
        groups: ['tc-editors', 'everyone'],
      },
    });
    expect(location(res)).toBe('/');
    expect((await me(h, browser)).user).toMatchObject({ username: 'lee', role: 'editor' });
    const lee = findAccount(h.t.db, idOf(h, 'lee'));
    expect(lee).toMatchObject({ roleSource: 'idp', providers: ['oidc'] });
    expect(audits(h, 'user.created_via_sso')).toEqual([
      { actor_name: 'lee', target_name: 'lee', details: { role: 'editor' } },
    ]);

    // Another person with the same name gets a suffix; the name never finds an account.
    await signIn(h, {
      sub: 'other-sub',
      claims: { preferred_username: 'lee', groups: ['everyone'] },
    });
    expect(findAccount(h.t.db, idOf(h, 'lee-2'))?.user.role).toBe('viewer');
    // A later sign-in with a changed name is still the same account.
    const later = await signIn(h, {
      sub: 'lee-sub',
      claims: { preferred_username: 'renamed', groups: ['tc-editors'] },
    });
    expect((await me(h, later.browser)).user?.username).toBe('lee');
    expect((h.t.db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n).toBe(3);
  });

  it('names an account from the email, then the subject', async () => {
    const h = await harness({ roleMap: ROLE_MAP, autoCreate: true });
    await signIn(h, { sub: 's1', claims: { email: 'ash.grey@example.com', groups: ['everyone'] } });
    await signIn(h, { sub: 'b7e1-42', claims: { groups: ['everyone'] } });
    expect(findAccount(h.t.db, idOf(h, 'ash.grey'))).not.toBeNull();
    expect(findAccount(h.t.db, idOf(h, 'b7e1-42'))).not.toBeNull();
  });

  it('refuses someone whose groups give no role, and makes nothing', async () => {
    const h = await harness({ roleMap: ROLE_MAP, autoCreate: true });
    const { res } = await signIn(h, {
      sub: 'x',
      claims: { preferred_username: 'x', groups: ['other'] },
    });
    expect(location(res)).toBe('/login?sso=no_role');
    const missing = await signIn(h, { sub: 'y', claims: { preferred_username: 'y' } });
    expect(location(missing.res)).toBe('/login?sso=no_role');
    expect((h.t.db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n).toBe(1);
    expect(audits(h, 'auth.sso_failed').map((a) => a.details)).toEqual([
      { code: 'no_role' },
      { code: 'no_role' },
    ]);
  });

  it('never enables a disabled account, nor makes a new one for its identity', async () => {
    const h = await harness({ roleMap: ROLE_MAP, autoCreate: true });
    await secondUser(h.t, 'viewer', 'kai');
    linkTo(h, idOf(h, 'kai'), 'kai-sub');
    setSource(h, idOf(h, 'kai'), 'idp');
    await send(h.t, 'POST', `/users/${idOf(h, 'kai')}/disable`, {
      headers: asSession(h.admin, true),
    });
    const { res } = await signIn(h, { sub: 'kai-sub', claims: { groups: ['tc-admins'] } });
    expect(location(res)).toBe('/login?sso=disabled');
    expect(findAccount(h.t.db, idOf(h, 'kai'))).toMatchObject({
      user: { role: 'viewer' },
      disabledAt: expect.any(String),
    });
    expect((h.t.db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n).toBe(2);
  });
});

describe('roles from groups', () => {
  it('sets the role of a provider-managed account at each sign-in, highest group first', async () => {
    const h = await harness({ roleMap: ROLE_MAP });
    await secondUser(h.t, 'viewer', 'kai');
    const kai = idOf(h, 'kai');
    linkTo(h, kai, 'kai-sub');
    setSource(h, kai, 'idp');

    await signIn(h, { sub: 'kai-sub', claims: { groups: ['everyone', 'tc-operators'] } });
    expect(findAccount(h.t.db, kai)?.user.role).toBe('operator');
    await signIn(h, { sub: 'kai-sub', claims: { groups: ['tc-admins', 'everyone'] } });
    expect(findAccount(h.t.db, kai)?.user.role).toBe('admin');
    await signIn(h, { sub: 'kai-sub', claims: { groups: ['everyone'] } });
    expect(findAccount(h.t.db, kai)?.user.role).toBe('viewer');
    expect(audits(h, 'user.role_synced').map((a) => a.details)).toEqual([
      { from: 'viewer', to: 'operator' },
      { from: 'operator', to: 'admin' },
      { from: 'admin', to: 'viewer' },
    ]);
  });

  it('narrows API tokens when the groups lower the role', async () => {
    const h = await harness({ roleMap: ROLE_MAP });
    const session = await secondUser(h.t, 'operator', 'kai');
    const kai = idOf(h, 'kai');
    linkTo(h, kai, 'kai-sub');
    setSource(h, kai, 'idp');
    const { token } = await createToken(h.t, session, {
      name: 'ci',
      scopes: ['read', 'jobs:create'],
    });
    const permissions = async () =>
      ((await (await send(h.t, 'GET', '/auth/me', { headers: bearer(token) })).json()) as MeOutput)
        .permissions;
    expect(await permissions()).toContain('jobs:create');
    await signIn(h, { sub: 'kai-sub', claims: { groups: ['everyone'] } });
    expect(await permissions()).not.toContain('jobs:create');
    expect(await permissions()).toContain('read');
  });

  it('refuses a sign-in whose groups give no role, and changes nothing', async () => {
    const h = await harness({ roleMap: ROLE_MAP });
    await secondUser(h.t, 'editor', 'kai');
    const kai = idOf(h, 'kai');
    linkTo(h, kai, 'kai-sub');
    setSource(h, kai, 'idp');
    const { res, browser } = await signIn(h, { sub: 'kai-sub', claims: { groups: ['other'] } });
    expect(location(res)).toBe('/login?sso=no_role');
    expect(browser.cookies.has(SESSION_COOKIE)).toBe(false);
    expect(findAccount(h.t.db, kai)?.user.role).toBe('editor');
  });

  it('leaves a manual role alone, and ignores groups without a role map', async () => {
    const manual = await harness({ roleMap: ROLE_MAP });
    await secondUser(manual.t, 'editor', 'kai');
    linkTo(manual, idOf(manual, 'kai'), 'kai-sub');
    const res = (await signIn(manual, { sub: 'kai-sub', claims: { groups: ['other'] } })).res;
    expect(location(res)).toBe('/');
    expect(findAccount(manual.t.db, idOf(manual, 'kai'))?.user.role).toBe('editor');

    const noMap = await harness();
    await secondUser(noMap.t, 'editor', 'kai');
    linkTo(noMap, idOf(noMap, 'kai'), 'kai-sub');
    setSource(noMap, idOf(noMap, 'kai'), 'idp');
    await signIn(noMap, { sub: 'kai-sub', claims: { groups: ['tc-admins'] } });
    expect(findAccount(noMap.t.db, idOf(noMap, 'kai'))?.user.role).toBe('editor');
  });

  it('never demotes the last active admin: it stays admin, with a warning and an audit entry', async () => {
    const h = await harness({ roleMap: ROLE_MAP });
    linkTo(h, adminId(h), 'admin-sub');
    setSource(h, adminId(h), 'idp');
    const { res, browser } = await signIn(h, {
      sub: 'admin-sub',
      claims: { groups: ['everyone'] },
    });
    expect(location(res)).toBe('/');
    expect((await me(h, browser)).user?.role).toBe('admin');
    expect(audits(h, 'user.role_synced').at(-1)?.details).toEqual({
      from: 'admin',
      to: 'admin',
      wanted: 'viewer',
      reason: 'last_admin',
    });
    expect(h.logs).toContainEqual(
      expect.objectContaining({
        msg: expect.stringMatching(/last active admin/),
        wanted: 'viewer',
      }),
    );

    // With another admin, the same groups demote it.
    await secondUser(h.t, 'admin', 'kai');
    await signIn(h, { sub: 'admin-sub', claims: { groups: ['everyone'] } });
    expect(findAccount(h.t.db, adminId(h))?.user.role).toBe('viewer');
  });

  it('asks the userinfo endpoint when the ID token lists no groups', async () => {
    const h = await harness({ roleMap: ROLE_MAP, autoCreate: true });
    const { res, browser } = await signIn(h, {
      sub: 'lee-sub',
      claims: { preferred_username: 'lee' },
      userinfo: { groups: ['tc-operators'] },
    });
    expect(location(res)).toBe('/');
    expect((await me(h, browser)).user).toMatchObject({ username: 'lee', role: 'operator' });
    expect(h.issuer.requests).toContain('/userinfo');
  });

  it('sets the role of an invited account from its groups when the admin chose so', async () => {
    const h = await harness({ roleMap: ROLE_MAP });
    const { link, user } = await invite(h, { username: 'sam', role: 'viewer', method: 'sso' });
    const switched = await send(h.t, 'PUT', `/users/${user.id}/role-source`, {
      body: { source: 'idp' },
      headers: asSession(h.admin, true),
    });
    expect(((await switched.json()) as ManagedUser).roleSource).toBe('idp');
    // No role from the groups: the invite is refused and stays usable.
    const refused = await takeUpInvite(h, link.token, { sub: 'sam-sub', claims: { groups: [] } });
    expect(location(refused.res)).toBe('/login?sso=no_role');
    expect(findOidcIdentity(h.t.db, user.id)).toBeNull();
    const ok = await takeUpInvite(h, link.token, {
      sub: 'sam-sub',
      claims: { groups: ['tc-editors'] },
    });
    expect((await me(h, ok.browser)).user).toMatchObject({ username: 'sam', role: 'editor' });
  });
});

describe('the Users page and single sign-on', () => {
  it('switches where a role comes from; a role chosen by hand makes it manual', async () => {
    const h = await harness({ roleMap: ROLE_MAP, autoCreate: true });
    expect(
      await (await send(h.t, 'GET', '/users/sso', { headers: asSession(h.admin, false) })).json(),
    ).toEqual({ provider: 'Home SSO', rolesFromGroups: true, autoCreate: true });
    await secondUser(h.t, 'viewer', 'kai');
    const kai = idOf(h, 'kai');
    const put = (path: string, body: unknown) =>
      send(h.t, 'PUT', path, { body, headers: asSession(h.admin, true) });
    expect(
      ((await (await put(`/users/${kai}/role-source`, { source: 'idp' })).json()) as ManagedUser)
        .roleSource,
    ).toBe('idp');
    expect(audits(h, 'user.role_source_changed').at(-1)?.details).toEqual({
      from: 'manual',
      to: 'idp',
    });
    const set = (await (await put(`/users/${kai}/role`, { role: 'editor' })).json()) as ManagedUser;
    expect(set).toMatchObject({ role: 'editor', roleSource: 'manual' });
    // Not on your own account.
    expect((await put(`/users/${adminId(h)}/role-source`, { source: 'idp' })).status).toBe(403);
  });

  it('refuses roles from groups without a role map', async () => {
    const h = await harness();
    await secondUser(h.t, 'viewer', 'kai');
    const res = await send(h.t, 'PUT', `/users/${idOf(h, 'kai')}/role-source`, {
      body: { source: 'idp' },
      headers: asSession(h.admin, true),
    });
    expect(res.status).toBe(409);
  });

  it('lists how each account signs in', async () => {
    const h = await harness();
    await secondUser(h.t, 'viewer', 'kai');
    linkTo(h, idOf(h, 'kai'), 'kai-sub');
    const list = (await (
      await send(h.t, 'GET', '/users', { headers: asSession(h.admin, false) })
    ).json()) as ManagedUser[];
    expect(list.map((u) => [u.username, u.signInMethods, u.roleSource])).toEqual([
      ['admin', ['local'], 'manual'],
      ['kai', ['local', 'oidc'], 'manual'],
    ]);
  });

  it('removes an SSO link: its SSO sessions end, password sessions stay, the role becomes manual', async () => {
    const h = await harness({ roleMap: ROLE_MAP });
    const password = await secondUser(h.t, 'viewer', 'kai');
    const kai = idOf(h, 'kai');
    linkTo(h, kai, 'kai-sub');
    setSource(h, kai, 'idp');
    const sso = await signIn(h, { sub: 'kai-sub', claims: { groups: ['everyone'] } });
    const ssoCookie = sso.browser.cookies.get(SESSION_COOKIE) ?? '';
    const res = await send(h.t, 'POST', `/users/${kai}/sso/unlink`, {
      headers: asSession(h.admin, true),
    });
    expect(res.status).toBe(200);
    expect((await res.json()) as ManagedUser).toMatchObject({
      signInMethods: ['local'],
      roleSource: 'manual',
    });
    expect(findSession(h.t.db, hashSessionId(ssoCookie))).toBeNull();
    expect(findSession(h.t.db, hashSessionId(password.cookie))).not.toBeNull();
    expect(audits(h, 'user.identity_unlinked').at(-1)).toMatchObject({
      actor_name: 'admin',
      target_name: 'kai',
    });
    // Nothing left to remove.
    const again = await send(h.t, 'POST', `/users/${kai}/sso/unlink`, {
      headers: asSession(h.admin, true),
    });
    expect(again.status).toBe(404);
  });

  it("never removes the last admin's only way to sign in", async () => {
    const h = await harness();
    await secondUser(h.t, 'admin', 'kai');
    const kai = idOf(h, 'kai');
    // kai signs in with single sign-on only; the setup admin is then demoted by kai.
    h.t.db.prepare(`DELETE FROM user_identities WHERE user_id = ?`).run(kai);
    linkTo(h, kai, 'kai-sub');
    h.t.db.prepare(`UPDATE users SET role = 'viewer' WHERE id = ?`).run(adminId(h));
    const other = await secondUser(h.t, 'admin', 'lee');
    h.t.db.prepare(`DELETE FROM user_identities WHERE user_id = ?`).run(idOf(h, 'lee'));
    const res = await send(h.t, 'POST', `/users/${kai}/sso/unlink`, {
      headers: asSession(other, true),
    });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { code: string }).code).toBe('LAST_ADMIN');
    expect(findOidcIdentity(h.t.db, kai)).not.toBeNull();
  });
});

import type { MeOutput, Settings } from '@transcoda/contract';
import { SSO_CALLBACK_PATH, SSO_START_PATH } from '@transcoda/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../app/testing/app.ts';
import { asSession, login, type Session, send } from '../app/testing/http.ts';
import { SESSION_COOKIE } from '../auth/cookies.ts';
import { CLIENT_SECRET, FakeIssuer, ISSUER, OIDC_CONFIG } from '../auth/oidc/testing.ts';
import { hashSessionId } from '../auth/sessions.ts';
import { findSession } from '../db/repos/sessions.ts';
import { createLogger, type LogFields } from '../platform/logger.ts';
import type { OidcConfig } from '../platform/oidc-config.ts';
import { Browser, location } from './testing.ts';

const PUBLIC_URL = 'https://transcoda.example.net';
const DAY_MS = 24 * 3600 * 1000;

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

/** An app whose accounts are made at first sign-in, so a test signs in with SSO in one step. */
async function harness(over: Partial<OidcConfig> = {}): Promise<Harness> {
  const issuer = await FakeIssuer.create();
  const logs: LogFields[] = [];
  const base = createLogger('test');
  const capture = (entry: LogFields) => {
    logs.push(entry);
  };
  const t = createTestApp({
    config: {
      oidc: { ...OIDC_CONFIG, roleMap: { viewer: ['everyone'] }, autoCreate: true, ...over },
      publicUrl: PUBLIC_URL,
    },
    oidcFetch: issuer.fetch,
    log: { ...base, info: capture, warn: capture, error: capture },
  });
  open.push(t);
  const admin = await login(t);
  return { t, issuer, admin, logs };
}

/** Signs `kai` in with single sign-on: the session cookie and its CSRF token. */
async function ssoSession(h: Harness): Promise<Session> {
  const browser = new Browser();
  const start = await browser.get(h.t, `${SSO_START_PATH}?intent=signin`);
  const query = h.issuer.authorize(location(start), {
    sub: 'kai-subject',
    claims: { preferred_username: 'kai', groups: ['everyone'] },
  });
  const res = await browser.get(h.t, `${SSO_CALLBACK_PATH}?${query}`);
  expect(location(res)).toBe('/');
  const cookie = browser.cookies.get(SESSION_COOKIE) ?? '';
  return { cookie, csrf: (await me(h.t, cookie)).csrfToken ?? '' };
}

async function me(t: TestApp, cookie: string): Promise<MeOutput> {
  const res = await send(t, 'GET', '/auth/me', {
    headers: { cookie: `${SESSION_COOKIE}=${cookie}` },
  });
  return (await res.json()) as MeOutput;
}

async function logout(t: TestApp, s: Session): Promise<{ ok: true; redirectTo: string | null }> {
  const res = await send(t, 'POST', '/auth/logout', { headers: asSession(s, true) });
  expect(res.status).toBe(200);
  expect(res.headers.getSetCookie().join('\n')).toMatch(/tcd_session=;.*Max-Age=0/i);
  return (await res.json()) as { ok: true; redirectTo: string | null };
}

const gone = (t: TestApp, s: Session) => findSession(t.db, hashSessionId(s.cookie)) === null;

describe('signing out of a single sign-on session', () => {
  it('ends the Transcoda session only by default (TRANSCODA_OIDC_LOGOUT=local)', async () => {
    const h = await harness();
    const kai = await ssoSession(h);
    const asked = h.issuer.requests.length;
    expect(await logout(h.t, kai)).toEqual({ ok: true, redirectTo: null });
    expect(gone(h.t, kai)).toBe(true);
    expect((await me(h.t, kai.cookie)).user).toBeNull();
    expect(h.issuer.requests.length).toBe(asked);
  });

  it("with idp, also answers the provider's end-session URL, built from config only", async () => {
    const h = await harness({ logout: 'idp' });
    const kai = await ssoSession(h);
    const out = await logout(h.t, kai);
    expect(gone(h.t, kai)).toBe(true);
    const url = new URL(out.redirectTo ?? '');
    expect(`${url.origin}${url.pathname}`).toBe(`${ISSUER}/logout`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'transcoda',
      post_logout_redirect_uri: `${PUBLIC_URL}/login`,
    });
    // No provider token is kept, so none can be sent; nor the secret.
    expect(out.redirectTo).not.toContain('id_token_hint');
    expect(out.redirectTo).not.toContain(CLIENT_SECRET);
    const audit = h.t.db
      .prepare("SELECT actor_name FROM audit_log WHERE action = 'auth.signed_out'")
      .all();
    expect(audit).toEqual([{ actor_name: 'kai' }]);
  });

  it("never takes the post-logout address from the request's Host", async () => {
    const h = await harness({ logout: 'idp' });
    const kai = await ssoSession(h);
    const res = await send(h.t, 'POST', '/auth/logout', {
      headers: { ...asSession(kai, true), 'x-forwarded-host': 'evil.example.org' },
    });
    const { redirectTo } = (await res.json()) as { redirectTo: string };
    expect(new URL(redirectTo).searchParams.get('post_logout_redirect_uri')).toBe(
      `${PUBLIC_URL}/login`,
    );
  });

  it('with idp, a password session still signs out here only', async () => {
    const h = await harness({ logout: 'idp' });
    const asked = h.issuer.requests.length;
    expect(await logout(h.t, h.admin)).toEqual({ ok: true, redirectTo: null });
    expect(gone(h.t, h.admin)).toBe(true);
    expect(h.issuer.requests.length).toBe(asked);
  });

  it('with idp, a provider without an end-session endpoint ends the session here and logs why', async () => {
    const h = await harness({ logout: 'idp' });
    h.issuer.endSession = false;
    const kai = await ssoSession(h);
    expect(await logout(h.t, kai)).toEqual({ ok: true, redirectTo: null });
    expect(gone(h.t, kai)).toBe(true);
    expect(h.logs.some((l) => typeof l !== 'string' && /no end_session_endpoint/.test(l.msg))).toBe(
      true,
    );
  });

  it('with idp, a provider that is down ends the session here anyway', async () => {
    const h = await harness({ logout: 'idp' });
    const kai = await ssoSession(h);
    // A restart forgets discovery; the provider is down by the time the person signs out.
    const t2 = createTestApp({
      db: h.t.db,
      config: {
        oidc: { ...OIDC_CONFIG, logout: 'idp' },
        publicUrl: PUBLIC_URL,
      },
      oidcFetch: h.issuer.fetch,
      log: { ...createLogger('test'), warn: (e: LogFields) => void h.logs.push(e) },
    });
    open.push(t2);
    h.issuer.up = false;
    expect(await logout(t2, kai)).toEqual({ ok: true, redirectTo: null });
    expect(gone(t2, kai)).toBe(true);
    expect(
      h.logs.some((l) => typeof l !== 'string' && /discovery failed while signing out/.test(l.msg)),
    ).toBe(true);
  });
});

describe('single sign-on session lifetime', () => {
  it('lasts TRANSCODA_OIDC_SESSION_DAYS and never slides', async () => {
    const h = await harness({ sessionDays: 2 });
    const kai = await ssoSession(h);
    const row = findSession(h.t.db, hashSessionId(kai.cookie));
    expect(row?.method).toBe('oidc');
    expect(Date.parse(row?.expiresAt ?? '')).toBe(h.t.clock.now().getTime() + 2 * DAY_MS);
    h.t.clock.advance(DAY_MS);
    expect((await me(h.t, kai.cookie)).user?.username).toBe('kai');
    h.t.clock.advance(DAY_MS);
    expect((await me(h.t, kai.cookie)).user).toBeNull();
    // A password session keeps its 30 days.
    expect((await me(h.t, h.admin.cookie)).user?.username).toBe('admin');
  });
});

describe('Settings shows single sign-on read-only', () => {
  it('names the TRANSCODA_OIDC_* values, the secret only as set', async () => {
    const h = await harness({ logout: 'idp', sessionDays: 3 });
    const res = await send(h.t, 'GET', '/settings', { headers: asSession(h.admin, false) });
    const body = await res.text();
    expect(body).not.toContain(CLIENT_SECRET);
    const sso = (JSON.parse(body) as Settings).users.sso;
    expect(sso.status).toBe('on');
    expect(sso.issuer.value).toBe(ISSUER);
    expect(sso.clientId.value).toBe('transcoda');
    expect(sso.clientSecret).toMatchObject({ value: true });
    expect(sso.name.value).toBe('Home SSO');
    expect(sso.scopes.value).toEqual(['openid', 'profile', 'email']);
    expect(sso.groupsClaim.value).toBe('groups');
    expect(sso.roleMap.value).toEqual([{ role: 'viewer', groups: ['everyone'] }]);
    expect(sso.autoCreate.value).toBe(true);
    expect(sso.logout.value).toBe('idp');
    expect(sso.sessionDays.value).toBe(3);
  });

  it('says why single sign-on is off', async () => {
    const off = createTestApp({ config: { oidc: null } });
    open.push(off);
    const s = await login(off);
    const read = async (t: TestApp, session: Session) =>
      (
        (await (
          await send(t, 'GET', '/settings', { headers: asSession(session, false) })
        ).json()) as Settings
      ).users.sso;
    expect(await read(off, s)).toMatchObject({ status: 'off', issuer: { value: null } });
    const noUrl = createTestApp({ config: { oidc: OIDC_CONFIG, publicUrl: null } });
    open.push(noUrl);
    expect(await read(noUrl, await login(noUrl))).toMatchObject({
      status: 'no-public-url',
      issuer: { value: ISSUER },
    });
  });
});

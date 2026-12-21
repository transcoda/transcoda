import type { MeOutput, SsoLinkOutput } from '@transcoda/contract';
import { SSO_CALLBACK_PATH, SSO_START_PATH } from '@transcoda/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
import { CLIENT_SECRET, FakeIssuer, ISSUER, OIDC_CONFIG } from '../auth/oidc/testing.ts';
import { hashSessionId, SSO_SESSION_TTL_MS } from '../auth/sessions.ts';
import { findSession } from '../db/repos/sessions.ts';
import { addIdentity, findOidcIdentity } from '../db/repos/users.ts';
import { createLogger, type LogFields } from '../platform/logger.ts';

const PUBLIC_URL = 'https://transcoda.example.net';

/** A browser's cookie jar, enough for the sign-in: the session and the sign-in binding. */
class Browser {
  readonly cookies = new Map<string, string>();

  constructor(session?: Session) {
    if (session) this.cookies.set(SESSION_COOKIE, session.cookie);
  }

  header(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  async get(t: TestApp, path: string, headers: Record<string, string> = {}): Promise<Response> {
    const res = await t.app.request(path, {
      headers: { host: HOST, cookie: this.header(), 'sec-fetch-site': 'same-origin', ...headers },
    });
    for (const line of res.headers.getSetCookie()) {
      const [pair, ...attrs] = line.split(';');
      const eq = (pair ?? '').indexOf('=');
      const name = (pair ?? '').slice(0, eq).trim();
      const value = (pair ?? '').slice(eq + 1).trim();
      const gone = attrs.some((a) => /max-age=0/i.test(a.trim()));
      if (gone || value === '') this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    return res;
  }
}

const location = (res: Response) => res.headers.get('location') ?? '';

describe('single sign-on', () => {
  let t: TestApp;
  let issuer: FakeIssuer;
  let admin: Session;
  let logs: LogFields[];

  beforeEach(async () => {
    issuer = await FakeIssuer.create();
    logs = [];
    const base = createLogger('test');
    const capture = (entry: LogFields) => {
      logs.push(entry);
    };
    t = createTestApp({
      config: { oidc: OIDC_CONFIG, publicUrl: PUBLIC_URL },
      oidcFetch: issuer.fetch,
      log: { ...base, info: capture, warn: capture, error: capture },
    });
    admin = await login(t);
  });
  afterEach(() => t.close());

  /** Starts a sign-in in `browser` and lets the person through at the provider. */
  async function atProvider(
    browser: Browser,
    opts: Parameters<FakeIssuer['authorize']>[1] = {},
    start = `${SSO_START_PATH}?intent=signin`,
  ): Promise<URLSearchParams> {
    const res = await browser.get(t, start);
    expect(res.status).toBe(302);
    expect(location(res).startsWith(`${ISSUER}/authorize?`)).toBe(true);
    return issuer.authorize(location(res), opts);
  }

  const callback = (browser: Browser, query: URLSearchParams) =>
    browser.get(t, `${SSO_CALLBACK_PATH}?${query}`);

  /** Links the admin to `sub` through Settings → Account. */
  async function linkAdmin(sub = 'subject-1'): Promise<Response> {
    const browser = new Browser(admin);
    const query = await atProvider(browser, { sub }, `${SSO_START_PATH}?intent=link`);
    return callback(browser, query);
  }

  const lastAudit = (action: string) =>
    t.db
      .prepare('SELECT * FROM audit_log WHERE action = ? ORDER BY rowid DESC LIMIT 1')
      .get(action) as { actor_name: string | null; details: string } | undefined;

  it('says the provider name in auth.me', async () => {
    const me = (await (await send(t, 'GET', '/auth/me')).json()) as MeOutput;
    expect(me.sso).toEqual({ name: 'Home SSO' });
  });

  it('sends the browser to the provider with PKCE, state, nonce and the configured redirect URI', async () => {
    const browser = new Browser();
    // A spoofed Host or X-Forwarded-Host never changes where the code goes.
    const res = await browser.get(t, `${SSO_START_PATH}?intent=signin`, {
      'x-forwarded-host': 'evil.example.com',
    });
    const url = new URL(location(res));
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: 'transcoda',
      response_type: 'code',
      redirect_uri: `${PUBLIC_URL}${SSO_CALLBACK_PATH}`,
      scope: 'openid profile email',
      code_challenge_method: 'S256',
    });
    expect(url.searchParams.get('state')).toMatch(/.{20,}/);
    expect(url.searchParams.get('nonce')).toMatch(/.{20,}/);
    expect(url.searchParams.has('response_mode')).toBe(false);
    const cookie = res.headers.getSetCookie().find((c) => c.startsWith(`${OIDC_COOKIE}=`)) ?? '';
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(cookie).toMatch(/Path=\/api\/auth\/oidc/);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('links the signed-in account, then signs it in with a 7-day session that replaces the old one', async () => {
    const linked = await linkAdmin();
    expect(location(linked)).toBe('/settings/account?sso=linked');
    expect(lastAudit('user.identity_linked')?.actor_name).toBe('admin');
    const adminId = (t.db.prepare('SELECT id FROM users').get() as { id: string }).id;
    expect(findOidcIdentity(t.db, adminId)).toMatchObject({ issuer: ISSUER, subject: 'subject-1' });

    // The browser is signed in already (the password session): signing in replaces it.
    const browser = new Browser(admin);
    const res = await callback(browser, await atProvider(browser));
    expect(res.status).toBe(302);
    expect(location(res)).toBe('/');
    const session = browser.cookies.get(SESSION_COOKIE) ?? '';
    expect(session).not.toBe(admin.cookie);
    expect(browser.cookies.has(OIDC_COOKIE)).toBe(false);
    expect(findSession(t.db, hashSessionId(admin.cookie))).toBeNull();
    const row = findSession(t.db, hashSessionId(session));
    expect(row?.method).toBe('oidc');
    expect(Date.parse(row?.expiresAt ?? '')).toBe(t.clock.now().getTime() + SSO_SESSION_TTL_MS);
    const me = (await (
      await send(t, 'GET', '/auth/me', { headers: asSession({ cookie: session, csrf: '' }, false) })
    ).json()) as MeOutput;
    expect(me.user?.username).toBe('admin');
    expect(JSON.parse(lastAudit('auth.signed_in')?.details ?? '{}')).toEqual({ method: 'oidc' });
  });

  it('returns to a safe path only', async () => {
    await linkAdmin();
    const go = async (returnTo: string) => {
      const browser = new Browser();
      const query = await atProvider(
        browser,
        {},
        `${SSO_START_PATH}?intent=signin&returnTo=${encodeURIComponent(returnTo)}`,
      );
      return location(await callback(browser, query));
    };
    expect(await go('/jobs?state=running')).toBe('/jobs?state=running');
    expect(await go('//evil.example.com/')).toBe('/');
    expect(await go('https://evil.example.com/')).toBe('/');
  });

  it('refuses an identity no account is linked to', async () => {
    const browser = new Browser();
    const res = await callback(browser, await atProvider(browser, { sub: 'stranger' }));
    expect(location(res)).toBe('/login?sso=no_account');
    expect(browser.cookies.has(SESSION_COOKIE)).toBe(false);
    expect(JSON.parse(lastAudit('auth.sso_failed')?.details ?? '{}')).toEqual({
      code: 'no_account',
    });
  });

  it('never matches by email or user name', async () => {
    const browser = new Browser();
    const query = await atProvider(browser, {
      sub: 'someone-else',
      claims: { email: 'admin@example.com', preferred_username: 'admin' },
    });
    expect(location(await callback(browser, query))).toBe('/login?sso=no_account');
  });

  it('refuses a state it does not know, and a callback replayed', async () => {
    await linkAdmin();
    const browser = new Browser();
    const query = await atProvider(browser);
    const forged = new URLSearchParams(query);
    forged.set('state', 'not-a-state');
    expect(location(await callback(browser, forged))).toBe('/login?sso=expired');
    // The real state still works once; the same callback again finds nothing.
    const again = new Browser();
    const second = await atProvider(again);
    expect(location(await callback(again, second))).toBe('/');
    again.cookies.delete(SESSION_COOKIE);
    expect(location(await callback(again, second))).toBe('/login?sso=expired');
  });

  it('refuses a code used once already', async () => {
    await linkAdmin();
    const first = new Browser();
    const used = await atProvider(first);
    expect(location(await callback(first, used))).toBe('/');
    // A fresh sign-in, but the callback carries the spent code.
    const browser = new Browser();
    const fresh = await atProvider(browser);
    const replay = new URLSearchParams(fresh);
    replay.set('code', used.get('code') ?? '');
    expect(location(await callback(browser, replay))).toBe('/login?sso=provider');
    expect(browser.cookies.has(SESSION_COOKIE)).toBe(false);
  });

  it('refuses a callback in a browser that did not start the sign-in', async () => {
    await linkAdmin();
    const started = new Browser();
    const query = await atProvider(started);
    const other = new Browser();
    expect(location(await callback(other, query))).toBe('/login?sso=expired');
    // The state is used up by the attempt: the right browser can't finish it afterwards either.
    expect(location(await callback(started, query))).toBe('/login?sso=expired');
  });

  it.each([
    ['a wrong nonce', { nonce: 'other-nonce' }],
    ['a wrong audience', { aud: 'another-client' }],
    ['a wrong issuer', { iss: 'https://other.example.com' }],
    ['an expired ID token', { exp: Math.floor(Date.now() / 1000) - 600 }],
  ])('refuses an ID token with %s', async (_what, claims) => {
    await linkAdmin();
    const browser = new Browser();
    const res = await callback(browser, await atProvider(browser, { claims }));
    expect(location(res)).toBe('/login?sso=provider');
    expect(browser.cookies.has(SESSION_COOKIE)).toBe(false);
  });

  it('refuses a response from another issuer (RFC 9207)', async () => {
    await linkAdmin();
    const browser = new Browser();
    const query = await atProvider(browser);
    query.set('iss', 'https://other.example.com');
    expect(location(await callback(browser, query))).toBe('/login?sso=provider');
  });

  it('says when the person refused at the provider', async () => {
    const browser = new Browser();
    const res = await callback(browser, await atProvider(browser, { deny: true }));
    expect(location(res)).toBe('/login?sso=denied');
  });

  it('refuses a disabled account; the provider cannot enable it', async () => {
    await linkAdmin();
    t.db.prepare(`UPDATE users SET disabled_at = '2026-01-01T00:00:00.000Z'`).run();
    const browser = new Browser();
    const res = await callback(browser, await atProvider(browser));
    expect(location(res)).toBe('/login?sso=disabled');
    expect(browser.cookies.has(SESSION_COOKIE)).toBe(false);
    expect(lastAudit('auth.sso_failed')?.actor_name).toBe('admin');
  });

  it('refuses to link an identity another account has', async () => {
    await linkAdmin('shared');
    const other = await secondUser(t, 'viewer', 'robin');
    const browser = new Browser(other);
    const query = await atProvider(browser, { sub: 'shared' }, `${SSO_START_PATH}?intent=link`);
    expect(location(await callback(browser, query))).toBe('/settings/account?sso=taken');
  });

  it('links only from a signed-in session on this site, and only that session finishes it', async () => {
    const anonymous = await new Browser().get(t, `${SSO_START_PATH}?intent=link`);
    expect(location(anonymous)).toBe('/login');
    const crossSite = await new Browser(admin).get(t, `${SSO_START_PATH}?intent=link`, {
      'sec-fetch-site': 'cross-site',
    });
    expect(crossSite.status).toBe(403);
    const { token } = await createToken(t, admin);
    const byToken = await t.app.request(`${SSO_START_PATH}?intent=link`, {
      headers: { host: HOST, ...bearer(token) },
    });
    expect(location(byToken)).toBe('/login');
    // The link started in the admin's session can't finish signed out.
    const browser = new Browser(admin);
    const query = await atProvider(browser, {}, `${SSO_START_PATH}?intent=link`);
    browser.cookies.delete(SESSION_COOKIE);
    expect(location(await callback(browser, query))).toBe('/settings/account?sso=expired');
  });

  it('rate-limits failed sign-ins per address, apart from password sign-in', async () => {
    const browser = new Browser();
    for (let i = 0; i < 5; i++) {
      expect(location(await callback(browser, new URLSearchParams({ state: `x${i}` })))).toBe(
        '/login?sso=expired',
      );
    }
    expect(location(await browser.get(t, `${SSO_START_PATH}?intent=signin`))).toBe(
      '/login?sso=rate_limited',
    );
    const password = await send(t, 'POST', '/auth/login', {
      body: { username: 'admin', password: 'correct-horse-battery' },
      headers: { origin: ORIGIN },
    });
    expect(password.status).toBe(200);
  });

  it('sends people back with "provider" when the provider is down, and tries discovery again later', async () => {
    issuer.up = false;
    const browser = new Browser();
    expect(location(await browser.get(t, `${SSO_START_PATH}?intent=signin`))).toBe(
      '/login?sso=provider',
    );
    issuer.up = true;
    const res = await browser.get(t, `${SSO_START_PATH}?intent=signin`);
    expect(location(res).startsWith(`${ISSUER}/authorize?`)).toBe(true);
  });

  it('shows the link in Settings and removes it, ending the other SSO sessions', async () => {
    await linkAdmin();
    const sso = new Browser();
    await callback(sso, await atProvider(sso));
    const ssoSession = sso.cookies.get(SESSION_COOKIE) ?? '';
    const pw = await login2();
    const link = (await (
      await send(t, 'GET', '/auth/sso', { headers: asSession(pw, false) })
    ).json()) as SsoLinkOutput;
    expect(link).toMatchObject({ provider: 'Home SSO', hasPassword: true });
    expect(link.linked?.createdAt).toBe(t.clock.now().toISOString());
    const { token } = await createToken(t, pw);
    expect((await send(t, 'POST', '/auth/sso/unlink', { headers: bearer(token) })).status).toBe(
      403,
    );
    const res = await send(t, 'POST', '/auth/sso/unlink', { headers: asSession(pw, true) });
    expect(res.status).toBe(200);
    expect(findSession(t.db, hashSessionId(ssoSession))).toBeNull();
    expect(findSession(t.db, hashSessionId(pw.cookie))).not.toBeNull();
    expect(lastAudit('user.identity_unlinked')?.actor_name).toBe('admin');
    const again = await send(t, 'POST', '/auth/sso/unlink', { headers: asSession(pw, true) });
    expect(again.status).toBe(404);
    // Signing in with the identity now finds no account.
    const browser = new Browser();
    expect(location(await callback(browser, await atProvider(browser)))).toBe(
      '/login?sso=no_account',
    );
  });

  it('keeps an account that only signs in with SSO from removing the link', async () => {
    const adminId = (t.db.prepare('SELECT id FROM users').get() as { id: string }).id;
    addIdentity(t.db, adminId, 'oidc', 'subject-1', t.clock.now(), ISSUER);
    t.db.prepare(`DELETE FROM user_identities WHERE provider = 'local'`).run();
    const res = await send(t, 'POST', '/auth/sso/unlink', { headers: asSession(admin, true) });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'SSO_LAST_SIGN_IN' });
  });

  it('never returns or logs the client secret', async () => {
    await linkAdmin();
    const browser = new Browser();
    await callback(browser, await atProvider(browser, { claims: { nonce: 'bad' } }));
    const settings = await send(t, 'GET', '/settings', { headers: asSession(admin, false) });
    expect(await settings.text()).not.toContain(CLIENT_SECRET);
    expect(JSON.stringify(logs)).not.toContain(CLIENT_SECRET);
    expect(logs.some((l) => typeof l !== 'string' && l.msg.startsWith('single sign-on:'))).toBe(
      true,
    );
  });

  /** A second password session of the admin. */
  async function login2(): Promise<Session> {
    const res = await send(t, 'POST', '/auth/login', {
      body: { username: 'admin', password: 'correct-horse-battery' },
      headers: { origin: ORIGIN },
    });
    const header = res.headers.getSetCookie().find((c) => c.startsWith(`${SESSION_COOKIE}=`)) ?? '';
    const cookie = header.slice(SESSION_COOKIE.length + 1).split(';')[0] ?? '';
    const me = (await (
      await send(t, 'GET', '/auth/me', { headers: { cookie: `${SESSION_COOKIE}=${cookie}` } })
    ).json()) as MeOutput;
    return { cookie, csrf: me.csrfToken ?? '' };
  }
});

describe('single sign-on, not set up', () => {
  it('answers 404 and auth.me says no provider', async () => {
    const t = createTestApp();
    try {
      expect(
        (await t.app.request(`${SSO_START_PATH}?intent=signin`, { headers: { host: HOST } }))
          .status,
      ).toBe(404);
      expect((await t.app.request(SSO_CALLBACK_PATH, { headers: { host: HOST } })).status).toBe(
        404,
      );
      expect(((await (await send(t, 'GET', '/auth/me')).json()) as MeOutput).sso).toBeNull();
    } finally {
      await t.close();
    }
  });

  it('stays off without TRANSCODA_PUBLIC_URL, and says why', async () => {
    const logs: LogFields[] = [];
    const base = createLogger('test');
    const t = createTestApp({
      config: { oidc: OIDC_CONFIG, publicUrl: null },
      log: { ...base, warn: (e) => logs.push(e) },
    });
    try {
      expect(t.deps.oidc).toBeNull();
      expect(logs.map((l) => (typeof l === 'string' ? l : l.msg)).join('\n')).toMatch(
        /TRANSCODA_PUBLIC_URL/,
      );
    } finally {
      await t.close();
    }
  });
});

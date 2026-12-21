import type { UserLinkIssued } from '@transcoda/contract';
import { describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../../app/testing/app.ts';
import {
  asSession,
  bearer,
  CREDS,
  createToken,
  login,
  ORIGIN,
  type Session,
  secondUser,
  send,
  withCsrf,
} from '../../app/testing/http.ts';
import { SESSION_COOKIE } from '../../auth/cookies.ts';
import { findAccount, findUserByUsername } from '../../db/repos/users.ts';
import type { LogFields } from '../../platform/logger.ts';

const PASSWORD = 'a-long-new-passphrase';
const DAY = 24 * 60 * 60 * 1000;

async function invited(
  t: TestApp,
  s: Session,
  username = 'sam',
  role = 'operator',
): Promise<UserLinkIssued> {
  const res = await send(t, 'POST', '/users', {
    body: { username, role },
    headers: asSession(s, true),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as UserLinkIssued;
}

const check = (t: TestApp, token: string, headers: Record<string, string> = {}) =>
  send(t, 'POST', '/auth/link/check', { body: { token }, headers });
const accept = (
  t: TestApp,
  token: string,
  password = PASSWORD,
  headers: Record<string, string> = {},
) => send(t, 'POST', '/auth/link', { body: { token, password }, headers });

function cookieOf(res: Response): string {
  const header = res.headers.getSetCookie().find((c) => c.startsWith(`${SESSION_COOKIE}=`)) ?? '';
  return header.slice(SESSION_COOKIE.length + 1).split(';')[0] ?? '';
}

const codeOf = async (res: Response) => ((await res.json()) as { code: string }).code;

describe('invite and password-reset links', () => {
  it('an invite names the account, sets its password, signs it in, and works once', async () => {
    const t = createTestApp();
    const s = await login(t);
    const { link } = await invited(t, s);

    const info = await check(t, link.token);
    expect(await info.json()).toEqual({
      username: 'sam',
      kind: 'invite',
      method: 'password',
      expiresAt: '2026-01-08T00:00:00.000Z',
      revokeTokens: false,
      sso: null,
    });

    t.clock.advance(60_000);
    const res = await accept(t, link.token, PASSWORD, { origin: ORIGIN });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { user: { username: string } }).user).toMatchObject({
      username: 'sam',
      role: 'operator',
    });
    const me = await send(t, 'GET', '/auth/me', {
      headers: { cookie: `${SESSION_COOKIE}=${cookieOf(res)}` },
    });
    expect(((await me.json()) as { user: { username: string } }).user.username).toBe('sam');
    const sam = findUserByUsername(t.db, 'sam');
    expect(sam && findAccount(t.db, sam.id)).toMatchObject({
      providers: ['local'],
      lastSignInAt: '2026-01-01T00:01:00.000Z',
    });

    // The new password signs in; the link is spent.
    const login2 = await send(t, 'POST', '/auth/login', {
      body: { username: 'sam', password: PASSWORD },
    });
    expect(login2.status).toBe(200);
    for (const again of [await check(t, link.token), await accept(t, link.token)]) {
      expect(again.status).toBe(410);
      expect(await codeOf(again)).toBe('LINK_INVALID');
    }
    const audit = t.db
      .prepare(
        `SELECT actor_kind, actor_name, target_name FROM audit_log WHERE action = 'user.invite_used'`,
      )
      .all();
    expect(audit).toEqual([{ actor_kind: 'user', actor_name: 'sam', target_name: 'sam' }]);
  });

  it('a reset replaces the password and ends every other session of the account', async () => {
    const t = createTestApp();
    const s = await login(t);
    const kai = await invited(t, s, 'kai', 'admin');
    await accept(t, kai.link.token);
    const admin = findUserByUsername(t.db, 'admin');
    // kai, another admin, issues a reset link for `admin`, whose session `s` is open.
    const kaiLogin = await send(t, 'POST', '/auth/login', {
      body: { username: 'kai', password: PASSWORD },
    });
    const kaiSession = await withCsrf(t, cookieOf(kaiLogin));
    const reset = await send(t, 'POST', `/users/${admin?.id}/link`, {
      headers: asSession(kaiSession, true),
    });
    const { link } = (await reset.json()) as UserLinkIssued;
    expect(((await (await check(t, link.token)).json()) as { kind: string }).kind).toBe('reset');

    const res = await accept(t, link.token, 'another-long-passphrase');
    expect(res.status).toBe(200);
    const old = await send(t, 'GET', '/auth/me', { headers: asSession(s, false) });
    expect(((await old.json()) as { user: unknown }).user).toBeNull();
    const kaiMe = await send(t, 'GET', '/auth/me', { headers: asSession(kaiSession, false) });
    expect(((await kaiMe.json()) as { user: { username: string } }).user.username).toBe('kai');
    const before = await send(t, 'POST', '/auth/login', { body: CREDS });
    expect(before.status).toBe(401);
    const after = await send(t, 'POST', '/auth/login', {
      body: { username: 'admin', password: 'another-long-passphrase' },
    });
    expect(after.status).toBe(200);
    expect(
      t.db
        .prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'user.password_reset'`)
        .get(),
    ).toEqual({ n: 1 });
  });

  it("a reset keeps the account's API tokens, unless the admin chose to revoke them", async () => {
    const t = createTestApp();
    const s = await login(t);
    const kai = await secondUser(t, 'admin', 'kai');
    const admin = findUserByUsername(t.db, 'admin');
    const reset = async (revokeTokens?: boolean) => {
      const res = await send(t, 'POST', `/users/${admin?.id}/link`, {
        body: revokeTokens === undefined ? {} : { revokeTokens },
        headers: asSession(kai, true),
      });
      return ((await res.json()) as UserLinkIssued).link;
    };
    const works = async (token: string) =>
      (await send(t, 'GET', '/workflows', { headers: bearer(token) })).status;

    const first = await createToken(t, s);
    const keep = await reset();
    expect(keep.revokeTokens).toBe(false);
    expect((await accept(t, keep.token)).status).toBe(200);
    expect(await works(first.token)).toBe(200);

    const relogin = await send(t, 'POST', '/auth/login', {
      body: { username: 'admin', password: PASSWORD },
    });
    const second = await createToken(t, await withCsrf(t, cookieOf(relogin)));
    const revoke = await reset(true);
    const info = (await (await check(t, revoke.token)).json()) as { revokeTokens: boolean };
    expect(info.revokeTokens).toBe(true);
    // Nothing is revoked until the link is used.
    expect(await works(second.token)).toBe(200);
    expect((await accept(t, revoke.token, 'another-long-passphrase')).status).toBe(200);
    expect(await works(first.token)).toBe(401);
    expect(await works(second.token)).toBe(401);

    const rows = t.db
      .prepare(
        `SELECT action, actor_name, target_name, details FROM audit_log
         WHERE action IN ('user.link_issued', 'user.tokens_revoked') ORDER BY id`,
      )
      .all();
    expect(rows).toEqual([
      expect.objectContaining({ details: '{"kind":"reset","revokeTokens":false}' }),
      expect.objectContaining({ details: '{"kind":"reset","revokeTokens":true}' }),
      {
        action: 'user.tokens_revoked',
        actor_name: 'admin',
        target_name: 'admin',
        details: '{"count":2,"reason":"password_reset"}',
      },
    ]);
  });

  it('every link that cannot be used reads the same: unknown, expired, replaced, disabled', async () => {
    const t = createTestApp();
    const s = await login(t);
    const expired = await invited(t, s, 'sam');
    const replaced = await invited(t, s, 'kai');
    await send(t, 'POST', `/users/${replaced.user.id}/link`, { headers: asSession(s, true) });
    const disabled = await invited(t, s, 'robin');
    await send(t, 'POST', `/users/${disabled.user.id}/disable`, { headers: asSession(s, true) });
    const bodies = new Set<string>();
    let address = 0;
    const refused = async (token: string) => {
      // Each from its own address, so the rate limit stays out of it.
      t.setRemoteAddr(`192.0.2.${++address}`);
      for (const res of [await check(t, token), await accept(t, token)]) {
        expect(res.status).toBe(410);
        bodies.add(await res.text());
      }
    };
    // Before anything expires: refused for being unknown, replaced or for a disabled account,
    // while a link that is none of these still works.
    for (const token of [`tcl_${'A'.repeat(43)}`, replaced.link.token, disabled.link.token]) {
      await refused(token);
    }
    expect((await check(t, expired.link.token)).status).toBe(200);
    // Then expiry on its own.
    t.clock.advance(7 * DAY);
    await refused(expired.link.token);
    expect(bodies.size).toBe(1);
    expect(findUserByUsername(t.db, 'sam')?.passwordHash).toBe('');
  });

  it('takes the setup password rule, a well-formed token, and a same-origin request', async () => {
    const t = createTestApp();
    const s = await login(t);
    const { link } = await invited(t, s);
    expect((await accept(t, link.token, 'short')).status).toBe(400);
    expect((await check(t, 'tcl_short')).status).toBe(400);
    const cross = await accept(t, link.token, PASSWORD, {
      origin: 'https://elsewhere.example',
    });
    expect(cross.status).toBe(403);
    expect(await codeOf(cross)).toBe('CSRF_FAILED');
    const site = await check(t, link.token, { 'sec-fetch-site': 'cross-site' });
    expect(site.status).toBe(403);
    // Still usable after the refused attempts.
    expect((await accept(t, link.token)).status).toBe(200);
  });

  it('rate-limits bad links by address, apart from sign-in', async () => {
    const t = createTestApp();
    const s = await login(t);
    const { link } = await invited(t, s);
    for (let i = 0; i < 5; i++) {
      expect((await check(t, `tcl_${String(i).repeat(43)}`)).status).toBe(410);
    }
    const limited = await check(t, link.token);
    expect(limited.status).toBe(429);
    expect(await codeOf(limited)).toBe('RATE_LIMITED');
    expect((await accept(t, link.token)).status).toBe(429);
    // Signing in from the same address is not locked by it.
    expect((await send(t, 'POST', '/auth/login', { body: CREDS })).status).toBe(200);
    // Another address may use its link.
    t.setRemoteAddr('192.0.2.7');
    expect((await accept(t, link.token)).status).toBe(200);
  });

  it('never writes a link secret to the log', async () => {
    const lines: string[] = [];
    const keep = (e: LogFields) => void lines.push(JSON.stringify(e));
    const t = createTestApp({ log: { info: keep, warn: keep, error: keep } });
    const s = await login(t);
    const { link } = await invited(t, s);
    await check(t, link.token);
    await accept(t, link.token);
    await accept(t, link.token);
    expect(lines.some((l) => l.includes('user.invited'))).toBe(true);
    expect(lines.join('\n')).not.toContain(link.token.slice(4));
  });
});

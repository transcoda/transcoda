import { describe, expect, it } from 'vitest';
import {
  AuthUserOutputSchema,
  ChangePasswordInputSchema,
  CredentialsSchema,
  contract,
  LogoutOutputSchema,
  MeOutputSchema,
  UserLinkUseInputSchema,
} from '../index.ts';
import { errorsOf, route } from './testing.ts';

describe('auth router', () => {
  it('rejects short passwords and usernames with spaces', () => {
    expect(CredentialsSchema.safeParse({ username: 'admin', password: 'short' }).success).toBe(
      false,
    );
    expect(
      CredentialsSchema.safeParse({ username: 'ad min', password: 'x'.repeat(12) }).success,
    ).toBe(false);
    expect(
      CredentialsSchema.safeParse({ username: 'admin', password: 'x'.repeat(12) }).success,
    ).toBe(true);
  });

  it('wraps the user as { user }', () => {
    const user = { id: 'u1', username: 'admin', role: 'admin', createdAt: '2026-01-01T00:00:00Z' };
    expect(AuthUserOutputSchema.safeParse({ user }).success).toBe(true);
    expect(AuthUserOutputSchema.safeParse(user).success).toBe(false);
    for (const proc of [contract.auth.setup, contract.auth.login]) {
      const out = proc['~orpc'].outputSchema;
      expect(out?.['~standard'].validate({ user })).not.toHaveProperty('issues');
      expect(out?.['~standard'].validate(user)).toHaveProperty('issues');
    }
  });

  it('auth.me carries the appearance', () => {
    const base = { setupRequired: false, user: null, permissions: [], csrfToken: null, sso: null };
    expect(MeOutputSchema.safeParse(base).success).toBe(false);
    expect(
      MeOutputSchema.safeParse({ ...base, appearance: { theme: 'system', serverName: null } })
        .success,
    ).toBe(true);
    expect(
      MeOutputSchema.safeParse({ ...base, appearance: { theme: 'blue', serverName: null } })
        .success,
    ).toBe(false);
  });

  it('a user carries a known role, and auth.me known permissions', () => {
    const user = { id: 'u1', username: 'ada', role: 'viewer', createdAt: '2026-01-01T00:00:00Z' };
    const appearance = { theme: 'system', serverName: null };
    const me = {
      setupRequired: false,
      user,
      permissions: ['read'],
      csrfToken: 'c',
      appearance,
      sso: null,
    };
    expect(MeOutputSchema.safeParse(me).success).toBe(true);
    expect(MeOutputSchema.safeParse({ ...me, sso: { name: 'Home SSO' } }).success).toBe(true);
    expect(MeOutputSchema.safeParse({ ...me, sso: undefined }).success).toBe(false);
    expect(MeOutputSchema.safeParse({ ...me, user: { ...user, role: 'owner' } }).success).toBe(
      false,
    );
    expect(MeOutputSchema.safeParse({ ...me, permissions: ['everything'] }).success).toBe(false);
  });

  it('logout may answer where to sign out at the provider, over http(s) only', () => {
    expect(LogoutOutputSchema.safeParse({ ok: true, redirectTo: null }).success).toBe(true);
    expect(
      LogoutOutputSchema.safeParse({
        ok: true,
        redirectTo: 'https://sso.example.com/logout?client_id=transcoda',
      }).success,
    ).toBe(true);
    expect(LogoutOutputSchema.safeParse({ ok: true }).success).toBe(false);
    for (const bad of ['javascript:alert(1)', '/login', 'data:text/html,x']) {
      expect(LogoutOutputSchema.safeParse({ ok: true, redirectTo: bad }).success).toBe(false);
    }
    expect(contract.auth.logout['~orpc'].outputSchema).toBe(LogoutOutputSchema);
  });

  it('a new password follows the setup rule', () => {
    expect(
      ChangePasswordInputSchema.safeParse({ currentPassword: 'x', newPassword: 'a'.repeat(11) })
        .success,
    ).toBe(false);
    expect(
      ChangePasswordInputSchema.safeParse({ currentPassword: '', newPassword: 'a'.repeat(12) })
        .success,
    ).toBe(false);
    expect(
      ChangePasswordInputSchema.safeParse({ currentPassword: 'x', newPassword: 'a'.repeat(12) })
        .success,
    ).toBe(true);
  });

  it('a link token is tcl_ and 43 base64url characters, and its password follows the setup rule', () => {
    const token = `tcl_${'A'.repeat(42)}-`;
    const ok = (t: string, password = 'a'.repeat(12)) =>
      UserLinkUseInputSchema.safeParse({ token: t, password }).success;
    expect(ok(token)).toBe(true);
    expect(ok(token, 'a'.repeat(11))).toBe(false);
    for (const bad of [
      '',
      `tcd_${'A'.repeat(43)}`,
      `tcl_${'A'.repeat(42)}`,
      `tcl_${'A'.repeat(42)}=`,
    ]) {
      expect(ok(bad), bad).toBe(false);
    }
  });

  it('the link procedures are public, same-origin POSTs that raise one error for every bad link', () => {
    expect(route(contract.auth.linkInfo)).toMatchObject({
      method: 'POST',
      path: '/auth/link/check',
    });
    expect(route(contract.auth.acceptLink)).toMatchObject({ method: 'POST', path: '/auth/link' });
    for (const p of [contract.auth.linkInfo, contract.auth.acceptLink]) {
      expect(errorsOf(p).sort()).toEqual(['CSRF_FAILED', 'LINK_INVALID', 'RATE_LIMITED']);
    }
    // Taking up an invite with single sign-on: the secret goes in the body, never a URL.
    expect(route(contract.auth.ssoInvite)).toMatchObject({
      method: 'POST',
      path: '/auth/link/sso',
    });
    expect(errorsOf(contract.auth.ssoInvite).sort()).toEqual([
      'CSRF_FAILED',
      'LINK_INVALID',
      'RATE_LIMITED',
      'SSO_UNAVAILABLE',
    ]);
  });

  it('the single sign-on link is read and removed on your own account', () => {
    expect(route(contract.auth.ssoLink)).toMatchObject({ method: 'GET', path: '/auth/sso' });
    expect(route(contract.auth.unlinkSso)).toMatchObject({
      method: 'POST',
      path: '/auth/sso/unlink',
    });
    expect(errorsOf(contract.auth.unlinkSso).sort()).toEqual([
      'CSRF_FAILED',
      'FORBIDDEN',
      'NOT_FOUND',
      'SSO_LAST_SIGN_IN',
      'UNAUTHORIZED',
    ]);
  });
});

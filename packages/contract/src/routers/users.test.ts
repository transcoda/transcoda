import { describe, expect, it } from 'vitest';
import { contract, ManagedUserSchema, UserInviteInputSchema } from '../index.ts';
import { errorsOf, route } from './testing.ts';

describe('users router', () => {
  it('lists, invites, issues links, changes roles, disables and enables; it deletes nothing', () => {
    expect(Object.keys(contract.users)).toEqual([
      'list',
      'sso',
      'invite',
      'issueLink',
      'setRole',
      'setRoleSource',
      'unlinkSso',
      'disable',
      'enable',
    ]);
    expect(route(contract.users.list)).toMatchObject({ method: 'GET', path: '/users' });
    expect(route(contract.users.invite)).toMatchObject({ method: 'POST', path: '/users' });
    expect(route(contract.users.setRole)).toMatchObject({
      method: 'PUT',
      path: '/users/{id}/role',
    });
    expect(errorsOf(contract.users.invite)).toContain('USERNAME_TAKEN');
    expect(errorsOf(contract.users.setRole)).toContain('LAST_ADMIN');
    expect(errorsOf(contract.users.disable)).toContain('LAST_ADMIN');
    expect(errorsOf(contract.users.issueLink)).toContain('USER_DISABLED');
    expect(route(contract.users.sso)).toMatchObject({ method: 'GET', path: '/users/sso' });
    expect(route(contract.users.setRoleSource)).toMatchObject({
      method: 'PUT',
      path: '/users/{id}/role-source',
    });
    expect(route(contract.users.unlinkSso)).toMatchObject({
      method: 'POST',
      path: '/users/{id}/sso/unlink',
    });
    expect(errorsOf(contract.users.unlinkSso)).toContain('LAST_ADMIN');
    expect(errorsOf(contract.users.invite)).toContain('SSO_UNAVAILABLE');
    expect(errorsOf(contract.users.setRoleSource)).toContain('SSO_UNAVAILABLE');
  });

  it('an invite is a password link unless it says single sign-on', () => {
    expect(UserInviteInputSchema.parse({ username: 'ada', role: 'viewer' }).method).toBeUndefined();
    expect(
      UserInviteInputSchema.parse({ username: 'ada', role: 'viewer', method: 'sso' }).method,
    ).toBe('sso');
    expect(
      UserInviteInputSchema.safeParse({ username: 'ada', role: 'viewer', method: 'email' }).success,
    ).toBe(false);
  });

  it('an invite takes a user name as setup does and a known role', () => {
    const ok = (input: unknown) => UserInviteInputSchema.safeParse(input).success;
    expect(ok({ username: 'ada', role: 'viewer' })).toBe(true);
    expect(UserInviteInputSchema.parse({ username: '  ada ', role: 'editor' }).username).toBe(
      'ada',
    );
    expect(ok({ username: 'a da', role: 'viewer' })).toBe(false);
    expect(ok({ username: 'x'.repeat(65), role: 'viewer' })).toBe(false);
    expect(ok({ username: 'ada', role: 'owner' })).toBe(false);
  });

  it('a listed account never carries a hash or a link secret', () => {
    expect(Object.keys(ManagedUserSchema.shape)).not.toContain('passwordHash');
    expect(Object.keys(ManagedUserSchema.shape.link.unwrap().shape)).toEqual([
      'kind',
      'method',
      'createdAt',
      'expiresAt',
      'revokeTokens',
    ]);
  });
});

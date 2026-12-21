import type { User } from '@transcoda/contract';
import { type Permission, permissionsOf, type RoleId } from '@transcoda/shared';
import type { AuthValue } from '../auth/AuthProvider.tsx';

/** A signed-in user of `role` (default admin). */
export function testUser(over: Partial<User> = {}): User {
  return {
    id: 'u1',
    username: 'admin',
    role: 'admin',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...over,
  };
}

/**
 * An AuthValue for an AuthContext.Provider: signed in as `user`, with its role's permissions
 * unless `permissions` says otherwise.
 */
export function authValue(
  over: Partial<Omit<AuthValue, 'can'>> & { role?: RoleId } = {},
): AuthValue {
  const { role, ...rest } = over;
  const user = rest.user ?? testUser(role ? { role } : {});
  const permissions: readonly Permission[] = rest.permissions ?? permissionsOf(user.role);
  return {
    status: 'authenticated',
    blockedHost: null,
    appearance: { theme: 'system', serverName: null },
    sso: null,
    setAppearance: () => {},
    refresh: async () => {},
    logout: async () => {},
    ...rest,
    user,
    permissions,
    can: (p) => permissions.includes(p),
  };
}

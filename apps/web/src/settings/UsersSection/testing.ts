import type { ManagedUser, UserLinkIssued } from '@transcoda/contract';

const DAY = 86_400_000;

/** One account as `users.list` returns it: an active viewer unless `over` says otherwise. */
export function managedUser(over: Partial<ManagedUser> = {}): ManagedUser {
  return {
    id: 'u2',
    username: 'sam',
    role: 'viewer',
    createdAt: '2026-10-01T09:00:00.000Z',
    status: 'active',
    disabledAt: null,
    lastSignInAt: new Date(Date.now() - 2 * 3600_000).toISOString(),
    signInMethods: ['local'],
    roleSource: 'manual',
    link: null,
    ...over,
  };
}

/** The list the section tests start from: the admin (signed in as `u1`), and three others. */
export function usersFixture(): ManagedUser[] {
  return [
    managedUser({ id: 'u1', username: 'admin', role: 'admin' }),
    managedUser(),
    managedUser({
      id: 'u3',
      username: 'kai',
      role: 'operator',
      status: 'invited',
      lastSignInAt: null,
      signInMethods: [],
      link: {
        kind: 'invite',
        method: 'password',
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 7 * DAY).toISOString(),
        revokeTokens: false,
      },
    }),
    managedUser({
      id: 'u4',
      username: 'robin',
      role: 'editor',
      status: 'disabled',
      disabledAt: '2026-11-20T10:00:00.000Z',
    }),
  ];
}

/** A link as `users.invite` or `users.issueLink` answers. */
export function issuedLink(
  user: ManagedUser,
  kind: 'invite' | 'reset',
  revokeTokens = false,
  method: 'password' | 'sso' = 'password',
): UserLinkIssued {
  const token = `tcl_${'x'.repeat(43)}`;
  return {
    user,
    link: {
      kind,
      method,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 7 * DAY).toISOString(),
      revokeTokens,
      token,
      path: `/invite#${token}`,
    },
  };
}

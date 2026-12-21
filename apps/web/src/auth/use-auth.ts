import type { User } from '@transcoda/contract';
import type { Permission, RoleId } from '@transcoda/shared';
import { useContext } from 'react';
import { AuthContext, type AuthValue } from './AuthProvider.tsx';

export function useAuth(): AuthValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}

const ALLOW_ALL = (_: Permission): boolean => true;

/**
 * `can(permission)` for hiding what the signed-in person's role does not allow. Outside an
 * AuthProvider (a page rendered on its own) everything shows: hiding is a convenience, and the
 * server refuses what the role lacks either way (docs/dev/server-api.md, "Auth").
 */
export function useCan(): (permission: Permission) => boolean {
  return useContext(AuthContext)?.can ?? ALLOW_ALL;
}

/** The signed-in person's role; null outside an AuthProvider or before sign-in. */
export function useRole(): RoleId | null {
  return useContext(AuthContext)?.user?.role ?? null;
}

/** The signed-in person's account; null outside an AuthProvider or before sign-in. */
export function useCurrentUser(): User | null {
  return useContext(AuthContext)?.user ?? null;
}

/** Single sign-on's provider; null outside an AuthProvider or when it is not set up. */
export function useSso(): { name: string } | null {
  return useContext(AuthContext)?.sso ?? null;
}

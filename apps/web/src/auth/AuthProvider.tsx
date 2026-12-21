import type { Appearance, User } from '@transcoda/contract';
import type { Permission } from '@transcoda/shared';
import { createContext, type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api/client.ts';
import { setCsrfToken } from '../api/csrf.ts';
import { blockedHost as blockedHostOf, onHostNotAllowed } from '../api/host-guard.ts';
import { leaveTo } from '../lib/leave.ts';
import { setServerTitle } from '../lib/page-title.ts';
import { applyTheme, cachedTheme } from '../lib/theme.ts';

export type AuthStatus = 'loading' | 'setup' | 'anonymous' | 'authenticated' | 'host-not-allowed';

export interface AuthValue {
  status: AuthStatus;
  user: User | null;
  /**
   * What the signed-in person's role allows (`auth.me`); empty before sign-in. The UI hides what
   * is not here; the server checks every call anyway.
   */
  permissions: readonly Permission[];
  /** Whether the role grants `permission`. */
  can(permission: Permission): boolean;
  /** The hostname the server rejected (status 'host-not-allowed'), else null. */
  blockedHost: string | null;
  /** The server's theme and name (`auth.me`); the theme is applied to the page. */
  appearance: Appearance;
  /** Single sign-on's provider (`auth.me`), for the sign-in page's button; null when not set up. */
  sso: { name: string } | null;
  /** After a settings save: the new appearance, applied at once. */
  setAppearance(a: Appearance): void;
  refresh(): Promise<void>;
  /** Signs out; a single sign-on session may then leave for the provider to sign out there too. */
  logout(): Promise<void>;
}

export const AuthContext = createContext<AuthValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>('loading');
  const [user, setUser] = useState<User | null>(null);
  const [permissions, setPermissions] = useState<readonly Permission[]>([]);
  const [blockedHost, setBlockedHost] = useState<string | null>(null);
  const [sso, setSso] = useState<{ name: string } | null>(null);
  // Until auth.me answers: the theme main.tsx applied from the cache, no name.
  const [appearance, setAppearanceState] = useState<Appearance>(() => ({
    theme: cachedTheme() ?? 'system',
    serverName: null,
  }));

  const setAppearance = useCallback((a: Appearance) => {
    applyTheme(a.theme);
    setAppearanceState(a);
  }, []);

  // The browser tab carries the server's name (signed in only: auth.me sends none before).
  useEffect(() => setServerTitle(appearance.serverName), [appearance.serverName]);

  const refresh = useCallback(async () => {
    const me = await api.auth.me();
    setCsrfToken(me.csrfToken);
    setAppearance(me.appearance);
    setUser(me.user);
    setPermissions(me.permissions ?? []);
    setSso(me.sso ?? null);
    setStatus(me.setupRequired ? 'setup' : me.user ? 'authenticated' : 'anonymous');
  }, [setAppearance]);

  const logout = useCallback(async () => {
    const { redirectTo } = await api.auth.logout();
    // A single sign-on session signing out at the provider too (TRANSCODA_OIDC_LOGOUT=idp): the
    // session here has ended; the provider ends its own and sends the browser back to /login.
    if (redirectTo) {
      leaveTo(redirectTo);
      return;
    }
    await refresh();
  }, [refresh]);

  const block = useCallback((host: string) => {
    setCsrfToken(null);
    setUser(null);
    setPermissions([]);
    setBlockedHost(host);
    setStatus('host-not-allowed');
  }, []);

  // Any API call rejected by the server's host check switches to the host-not-allowed screen.
  useEffect(() => onHostNotAllowed(block), [block]);

  useEffect(() => {
    refresh().catch((e: unknown) => {
      const host = blockedHostOf(e);
      if (host !== null) {
        block(host);
        return;
      }
      setCsrfToken(null);
      setUser(null);
      setPermissions([]);
      setStatus('anonymous');
    });
  }, [refresh, block]);

  const can = useCallback((p: Permission) => permissions.includes(p), [permissions]);
  const value = useMemo(
    () => ({
      status,
      user,
      permissions,
      can,
      blockedHost,
      appearance,
      sso,
      setAppearance,
      refresh,
      logout,
    }),
    [status, user, permissions, can, blockedHost, appearance, sso, setAppearance, refresh, logout],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

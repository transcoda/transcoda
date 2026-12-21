import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  me: vi.fn(),
  logout: vi.fn(),
  leaveTo: vi.fn(),
}));
vi.mock('../lib/leave.ts', () => ({ leaveTo: mocks.leaveTo }));
vi.mock('../api/client.ts', () => ({
  api: { auth: { me: mocks.me, logout: mocks.logout } },
}));

import { AuthProvider } from './AuthProvider.tsx';
import { useAuth } from './use-auth.ts';

const appearance = { theme: 'system' as const, serverName: null };
const signedIn = {
  setupRequired: false,
  user: { id: 'u1', username: 'kai', role: 'viewer', createdAt: '2026-01-01T00:00:00Z' },
  permissions: ['read'],
  csrfToken: 'c',
  appearance,
  sso: { name: 'Example SSO' },
};
const signedOut = { ...signedIn, user: null, permissions: [], csrfToken: null };

function Probe() {
  const { status, logout } = useAuth();
  return (
    <>
      <p>{status}</p>
      <button type="button" onClick={() => void logout()}>
        Sign out
      </button>
    </>
  );
}

beforeEach(() => {
  mocks.me.mockReset().mockResolvedValueOnce(signedIn).mockResolvedValue(signedOut);
  mocks.logout.mockReset();
  mocks.leaveTo.mockReset();
});
afterEach(cleanup);

describe('AuthProvider logout', () => {
  it('signs out here and shows the sign-in page when the server names nowhere to go', async () => {
    mocks.logout.mockResolvedValue({ ok: true, redirectTo: null });
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    await screen.findByText('authenticated');
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await screen.findByText('anonymous');
    expect(mocks.leaveTo).not.toHaveBeenCalled();
  });

  it("goes to the provider's end-session URL when the server answers one", async () => {
    const url = 'https://sso.example.com/logout?client_id=transcoda';
    mocks.logout.mockResolvedValue({ ok: true, redirectTo: url });
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    await screen.findByText('authenticated');
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(mocks.leaveTo).toHaveBeenCalledWith(url));
    expect(mocks.me).toHaveBeenCalledTimes(1);
  });
});

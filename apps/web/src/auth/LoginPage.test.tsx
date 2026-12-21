import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  sso: null as null | { name: string },
  refresh: vi.fn(),
  login: vi.fn(),
  error: null as null | { code: string; data?: unknown },
}));
vi.mock('../api/client.ts', () => ({
  api: {
    auth: { login: mocks.login },
    system: { health: vi.fn().mockResolvedValue({ status: 'ok', version: '0.0.0' }) },
  },
  isDefinedError: (e: unknown) => e !== null && e === mocks.error,
  safe: async (p: Promise<unknown>) => {
    try {
      return [null, await p];
    } catch {
      return [mocks.error, undefined];
    }
  },
}));
vi.mock('./use-auth.ts', () => ({
  useAuth: () => ({ refresh: mocks.refresh, sso: mocks.sso }),
}));

import { stylesCss } from '../styles/testing/css-source.ts';
import { renderAt } from '../testing/render.tsx';
import { LoginPage } from './LoginPage.tsx';

function submit() {
  fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'a' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'b' } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
}

beforeEach(() => {
  mocks.refresh.mockReset();
  mocks.login.mockReset().mockResolvedValue({ ok: true });
  mocks.error = null;
  mocks.sso = null;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('LoginPage', () => {
  it("doesn't name the server's address: the brand footer shows only the version", async () => {
    const { container } = render(<LoginPage />);
    const meta = container.querySelector('.auth-meta') as HTMLElement;
    await vi.waitFor(() => expect(meta.textContent).toBe('v0.0.0'));
    expect(container.textContent).not.toContain(window.location.hostname);
    expect(container.querySelector('.lead')).toBeNull();
    // Phone: the footer is hidden.
    expect(stylesCss).toMatch(/@media \(max-width: 899px\) \{[^@]*\.auth-meta \{\s*display: none;/);
  });

  it('shows an error instead of rejecting when refresh fails after login', async () => {
    mocks.refresh.mockRejectedValue(new Error('boom'));
    render(<LoginPage />);
    submit();
    expect((await screen.findByRole('alert')).textContent).toMatch(/loading your session failed/);
  });

  it('shows the wrong-credentials alert and marks the password field', async () => {
    mocks.error = { code: 'INVALID_CREDENTIALS' };
    mocks.login.mockRejectedValue(new Error('bad'));
    render(<LoginPage />);
    submit();
    expect((await screen.findByRole('alert')).textContent).toMatch(/wrong username or password/i);
    expect(screen.getByLabelText('Password').getAttribute('aria-invalid')).toBe('true');
  });

  it('says sign-in failed in a full sentence, like the other auth errors', async () => {
    mocks.error = { code: 'SOMETHING_ELSE' };
    mocks.login.mockRejectedValue(new Error('down'));
    render(<LoginPage />);
    submit();
    expect((await screen.findByRole('alert')).textContent).toBe("Couldn't sign in. Try again.");
  });

  it('locks the form while rate limited and unlocks after the wait', async () => {
    mocks.error = { code: 'RATE_LIMITED', data: { retryAfterSeconds: 2 } };
    mocks.login.mockRejectedValue(new Error('slow down'));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<LoginPage />);
    submit();
    expect((await screen.findByRole('alert')).textContent).toMatch(
      /too many attempts. try again shortly\.$/i,
    );
    const button = screen.getByRole('button', { name: /wait 2 s/ }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect((screen.getByLabelText('Password') as HTMLInputElement).disabled).toBe(true);
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByRole('button', { name: /wait 1 s/ })).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toMatch(/try again shortly\.$/i);
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect((screen.getByRole('button', { name: 'Sign in' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.activeElement).toBe(screen.getByLabelText('Password'));
  });
});

describe('LoginPage with single sign-on', () => {
  beforeEach(() => {
    mocks.sso = { name: 'Home SSO' };
  });

  it('offers the provider first and folds the password form away', () => {
    renderAt('/login', <LoginPage />);
    const button = screen.getByRole('link', { name: 'Sign in with Home SSO' });
    expect(button.getAttribute('href')).toBe('/api/auth/oidc/start?intent=signin');
    expect(screen.getAllByRole('heading', { name: 'Sign in' })).toHaveLength(1);
    expect(screen.queryByLabelText('Password')).toBeNull();
    const toggle = screen.getByRole('button', { name: 'Sign in with a password' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    submit();
    expect(mocks.login).toHaveBeenCalledWith({ username: 'a', password: 'b' });
    // Still one heading: the folded form has none of its own.
    expect(screen.getAllByRole('heading')).toHaveLength(1);
  });

  it('says why single sign-on did not work, in its own words', () => {
    renderAt('/login?sso=no_account', <LoginPage />);
    expect(screen.getByRole('alert').textContent).toBe(
      'No account here is linked to your Home SSO identity. Sign in with your password and link it under Settings → Account, or ask an admin.',
    );
  });

  it('shows nothing for a code it does not know', () => {
    renderAt('/login?sso=<script>', <LoginPage />);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows a rate limit as a warning to wait', () => {
    renderAt('/login?sso=rate_limited', <LoginPage />);
    const alert = screen.getByRole('alert');
    expect(alert.className).toContain('alert-warning');
    expect(alert.textContent).toBe('Too many sign-in attempts. Try again in a minute.');
  });
});

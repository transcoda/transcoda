import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  linkInfo: vi.fn(),
  acceptLink: vi.fn(),
  ssoInvite: vi.fn(),
  refresh: vi.fn(),
  leaveTo: vi.fn(),
}));
vi.mock('../lib/leave.ts', () => ({ leaveTo: mocks.leaveTo }));
vi.mock('../api/client.ts', async () => {
  const orpc = await import('@orpc/client');
  return {
    api: {
      auth: {
        linkInfo: mocks.linkInfo,
        acceptLink: mocks.acceptLink,
        ssoInvite: mocks.ssoInvite,
      },
      system: { health: vi.fn().mockResolvedValue({ status: 'ok', version: '0.0.0' }) },
    },
    isDefinedError: orpc.isDefinedError,
    safe: orpc.safe,
  };
});
vi.mock('./use-auth.ts', () => ({ useAuth: () => ({ refresh: mocks.refresh }) }));

import { ORPCError } from '@orpc/client';
import { renderAt } from '../testing/render.tsx';
import { InvitePage, LINK_INVALID_TEXT } from './InvitePage.tsx';

const TOKEN = `tcl_${'Ab3_-'.repeat(8)}xyz`;
const IN_A_WEEK = new Date(Date.now() + 7 * 86_400_000).toISOString();

const defined = (code: string, data?: unknown) =>
  new ORPCError(code, { defined: true, status: 400, message: code, data });

/** Opens the page at `/invite#<hash>` as a browser would. */
function open(hash = TOKEN) {
  window.history.replaceState(null, '', `/invite${hash ? `#${hash}` : ''}`);
  return renderAt('/invite', <InvitePage />);
}

beforeEach(() => {
  mocks.linkInfo.mockReset().mockResolvedValue({
    username: 'robin',
    kind: 'invite',
    method: 'password',
    expiresAt: IN_A_WEEK,
    revokeTokens: false,
    sso: null,
  });
  mocks.ssoInvite.mockReset();
  mocks.acceptLink.mockReset().mockResolvedValue({ user: {} });
  mocks.refresh.mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});

describe('InvitePage', () => {
  it('reads the secret from the fragment, takes it out of the address, and names the account', async () => {
    open();
    expect(await screen.findByRole('heading', { name: 'Choose a password' })).toBeTruthy();
    expect(mocks.linkInfo).toHaveBeenCalledWith({ token: TOKEN });
    expect(window.location.hash).toBe('');
    expect(window.location.pathname).toBe('/invite');
    expect(screen.getByText('Invite')).toBeTruthy();
    const name = screen.getByLabelText('Username') as HTMLInputElement;
    expect(name.value).toBe('robin');
    expect(name.readOnly).toBe(true);
    expect(name.autocomplete).toBe('username');
    expect((screen.getByLabelText('Password') as HTMLInputElement).autocomplete).toBe(
      'new-password',
    );
  });

  it('a reset link says it signs the account out everywhere else', async () => {
    mocks.linkInfo.mockResolvedValue({
      username: 'robin',
      kind: 'reset',
      expiresAt: IN_A_WEEK,
      revokeTokens: false,
    });
    open();
    expect(await screen.findByText('Password reset')).toBeTruthy();
    expect(screen.getByText(/signs this account out everywhere else\. /)).toBeTruthy();
  });

  it('a reset link that revokes the API tokens says so', async () => {
    mocks.linkInfo.mockResolvedValue({
      username: 'robin',
      kind: 'reset',
      expiresAt: IN_A_WEEK,
      revokeTokens: true,
    });
    open();
    expect(await screen.findByText(/everywhere else and revokes its API tokens\./)).toBeTruthy();
  });

  it('sets the password, loads the session and goes to the start page', async () => {
    open();
    const password = await screen.findByLabelText('Password');
    fireEvent.change(password, { target: { value: 'a long enough secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'Set password and sign in' }));
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalled());
    expect(mocks.acceptLink).toHaveBeenCalledWith({
      token: TOKEN,
      password: 'a long enough secret',
    });
  });

  it('when the session fails to load, Try again loads it without using the link again', async () => {
    mocks.refresh.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(undefined);
    open();
    fireEvent.change(await screen.findByLabelText('Password'), {
      target: { value: 'a long enough secret' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Set password and sign in' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Your password is set, but loading your session failed.',
    );
    expect(screen.queryByLabelText('Password')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalledTimes(2));
    expect(mocks.acceptLink).toHaveBeenCalledTimes(1);
  });

  it('holds a short password back and says why, as setup does', async () => {
    open();
    fireEvent.change(await screen.findByLabelText('Password'), { target: { value: 'short' } });
    fireEvent.click(screen.getByRole('button', { name: 'Set password and sign in' }));
    expect(screen.getByRole('alert').textContent).toBe(
      'Use at least 12 characters for the password.',
    );
    expect(mocks.acceptLink).not.toHaveBeenCalled();
  });

  it.each([
    ['no fragment', ''],
    ['a fragment that is not a link', 'not-a-token'],
  ])('%s: one answer, and nothing is asked of the server', async (_, hash) => {
    open(hash);
    expect((await screen.findByRole('alert')).textContent).toBe(LINK_INVALID_TEXT);
    expect(mocks.linkInfo).not.toHaveBeenCalled();
    expect(screen.getByRole('link', { name: 'Go to sign in' }).getAttribute('href')).toBe('/login');
  });

  it('a link the server refuses gets the same answer, whatever the reason', async () => {
    mocks.linkInfo.mockRejectedValue(defined('LINK_INVALID'));
    open();
    expect((await screen.findByRole('alert')).textContent).toBe(LINK_INVALID_TEXT);
    expect(screen.queryByLabelText('Password')).toBeNull();
  });

  it('a link used up meanwhile turns into the same answer on submit', async () => {
    mocks.acceptLink.mockRejectedValue(defined('LINK_INVALID'));
    open();
    fireEvent.change(await screen.findByLabelText('Password'), {
      target: { value: 'a long enough secret' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Set password and sign in' }));
    expect((await screen.findByRole('alert')).textContent).toBe(LINK_INVALID_TEXT);
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it('rate limited: says how long to wait, and Try again checks once more', async () => {
    mocks.linkInfo.mockRejectedValueOnce(defined('RATE_LIMITED', { retryAfterSeconds: 42 }));
    open();
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Too many attempts. Try again in 42 s.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByLabelText('Password')).toBeTruthy();
    expect(mocks.linkInfo).toHaveBeenCalledTimes(2);
  });

  it('rate limited on submit: the form locks with a countdown', async () => {
    mocks.acceptLink.mockRejectedValue(defined('RATE_LIMITED', { retryAfterSeconds: 5 }));
    open();
    fireEvent.change(await screen.findByLabelText('Password'), {
      target: { value: 'a long enough secret' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Set password and sign in' }));
    expect(await screen.findByRole('button', { name: 'Set password · wait 5 s' })).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe('Too many attempts. Try again shortly.');
  });

  describe('a single sign-on link', () => {
    beforeEach(() => {
      mocks.linkInfo.mockResolvedValue({
        username: 'robin',
        kind: 'invite',
        method: 'sso',
        expiresAt: IN_A_WEEK,
        revokeTokens: false,
        sso: { name: 'Home SSO' },
      });
    });

    it('asks for no password, and sends the person to the provider', async () => {
      mocks.leaveTo.mockReset();
      mocks.ssoInvite.mockResolvedValue({ url: 'https://sso.example.com/authorize?state=s' });
      open();
      expect(await screen.findByRole('heading', { name: 'Sign in to accept' })).toBeTruthy();
      expect(screen.getByText(/Your account on this server is robin/)).toBeTruthy();
      expect(screen.queryByLabelText('Password')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Sign in with Home SSO' }));
      await waitFor(() =>
        expect(mocks.leaveTo).toHaveBeenCalledWith('https://sso.example.com/authorize?state=s'),
      );
      expect(mocks.ssoInvite).toHaveBeenCalledWith({ token: TOKEN });
      expect(mocks.acceptLink).not.toHaveBeenCalled();
    });

    it('says the link is no longer valid when the server says so', async () => {
      mocks.ssoInvite.mockRejectedValue(defined('LINK_INVALID'));
      open();
      fireEvent.click(await screen.findByRole('button', { name: 'Sign in with Home SSO' }));
      expect(await screen.findByText(LINK_INVALID_TEXT)).toBeTruthy();
    });

    it('says when the provider could not be reached', async () => {
      mocks.ssoInvite.mockRejectedValue(
        new ORPCError('SSO_UNAVAILABLE', {
          defined: true,
          status: 409,
          message: "Couldn't reach Home SSO. Try again in a moment.",
        }),
      );
      open();
      fireEvent.click(await screen.findByRole('button', { name: 'Sign in with Home SSO' }));
      expect((await screen.findByRole('alert')).textContent).toBe(
        "Couldn't reach Home SSO. Try again in a moment.",
      );
    });

    it('says when single sign-on is no longer set up', async () => {
      mocks.linkInfo.mockResolvedValue({
        username: 'robin',
        kind: 'invite',
        method: 'sso',
        expiresAt: IN_A_WEEK,
        revokeTokens: false,
        sso: null,
      });
      open();
      expect(await screen.findByText(/single sign-on is not set up on this server/)).toBeTruthy();
      expect(screen.queryByRole('button', { name: /Sign in with/ })).toBeNull();
    });
  });
});

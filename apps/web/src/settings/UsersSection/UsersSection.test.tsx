import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SSO_ON, settingsFixture } from '../testing.ts';
import { issuedLink, managedUser, usersFixture } from './testing.ts';

const mocks = vi.hoisted(() => ({
  users: {
    list: vi.fn(),
    sso: vi.fn(),
    invite: vi.fn(),
    issueLink: vi.fn(),
    setRole: vi.fn(),
    setRoleSource: vi.fn(),
    unlinkSso: vi.fn(),
    disable: vi.fn(),
    enable: vi.fn(),
  },
  settings: { get: vi.fn(), update: vi.fn() },
}));
vi.mock('../../api/client.ts', async () => {
  const orpc = await import('@orpc/client');
  return { api: mocks, isDefinedError: orpc.isDefinedError, safe: orpc.safe };
});

import { ORPCError } from '@orpc/client';
import { AuthContext } from '../../auth/AuthProvider.tsx';
import { authValue } from '../../testing/auth.ts';
import { renderAt } from '../../testing/render.tsx';
import { UsersSection } from './UsersSection.tsx';

const NO_SSO = { provider: null, rolesFromGroups: false, autoCreate: false };
const SSO = { provider: 'Home SSO', rolesFromGroups: true, autoCreate: false };

const defined = (code: string, message = code) =>
  new ORPCError(code, { defined: true, status: 409, message });

function show() {
  return renderAt(
    '/settings/users',
    <AuthContext.Provider value={authValue({ role: 'admin' })}>
      <UsersSection />
    </AuthContext.Provider>,
  );
}

const rowOf = (name: string) =>
  within(screen.getByRole('region', { name: 'Accounts' }))
    .getByText(name, { selector: '.users-name > span' })
    .closest('tr') as HTMLElement;

function pick(name: string, item: string) {
  fireEvent.click(screen.getByRole('button', { name: `Actions for ${name}` }));
  fireEvent.click(screen.getByRole('menuitem', { name: item }));
}

beforeEach(() => {
  mocks.users.list.mockReset().mockResolvedValue(usersFixture());
  mocks.users.sso.mockReset().mockResolvedValue(NO_SSO);
  for (const f of [
    'invite',
    'issueLink',
    'setRole',
    'setRoleSource',
    'unlinkSso',
    'disable',
    'enable',
  ] as const) {
    mocks.users[f].mockReset();
  }
  mocks.settings.get.mockReset().mockResolvedValue(settingsFixture());
  mocks.settings.update.mockReset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('UsersSection', () => {
  it('lists each account with its role, status, last sign-in and creation date', async () => {
    show();
    await screen.findByRole('region', { name: 'Accounts' });
    const sam = within(rowOf('sam'));
    expect(sam.getByText('Viewer')).toBeTruthy();
    expect(sam.getByText('Active')).toBeTruthy();
    expect(sam.getByText('2 h ago')).toBeTruthy();
    const kai = within(rowOf('kai'));
    expect(kai.getByText('Operator')).toBeTruthy();
    expect(kai.getByText('Invited')).toBeTruthy();
    expect(kai.getByText(/Link expires/)).toBeTruthy();
    expect(kai.getByText('Never')).toBeTruthy();
    expect(within(rowOf('robin')).getByText('Disabled')).toBeTruthy();
  });

  it('marks your own row and offers it no actions', async () => {
    show();
    await screen.findByRole('region', { name: 'Accounts' });
    const me = within(rowOf('admin'));
    expect(me.getByText('You')).toBeTruthy();
    expect(me.getByText('Your own account')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Actions for admin' })).toBeNull();
  });

  it('offers what fits the state: a new invite link, a reset link, or Enable', async () => {
    show();
    await screen.findByRole('region', { name: 'Accounts' });
    const items = (name: string) => {
      fireEvent.click(screen.getByRole('button', { name: `Actions for ${name}` }));
      const labels = within(screen.getByRole('menu')).getAllByRole('menuitem');
      const out = labels.map((i) => i.textContent);
      fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
      return out;
    };
    expect(items('sam')).toEqual(['Change role', 'Password reset link', 'Disable']);
    expect(items('kai')).toEqual(['Change role', 'New invite link', 'Disable']);
    expect(items('robin')).toEqual(['Enable']);
  });

  it('invites a user with a role and shows the link once, with Copy', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const ada = managedUser({ id: 'u9', username: 'ada', role: 'editor', status: 'invited' });
    mocks.users.invite.mockResolvedValue(issuedLink(ada, 'invite'));
    show();
    await screen.findByRole('region', { name: 'Accounts' });
    fireEvent.click(screen.getByRole('button', { name: 'Invite user' }));
    const dialog = screen.getByRole('dialog', { name: 'Invite a user' });
    fireEvent.change(within(dialog).getByLabelText(/^User name/), { target: { value: ' ada ' } });
    fireEvent.click(within(dialog).getByRole('radio', { name: /^Editor/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create invite link' }));
    const reveal = await screen.findByRole('region', { name: 'Invite link for ada' });
    expect(mocks.users.invite).toHaveBeenCalledWith({ username: 'ada', role: 'editor' });
    const url = `${window.location.origin}/invite#tcl_${'x'.repeat(43)}`;
    expect(within(reveal).getByText(url)).toBeTruthy();
    expect(within(reveal).getByText("Copy it now. It won't be shown again.")).toBeTruthy();
    fireEvent.click(within(reveal).getByRole('button', { name: 'Copy' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(url));
    fireEvent.click(within(reveal).getByRole('button', { name: "I've saved it" }));
    expect(screen.queryByText(url)).toBeNull();
    expect(mocks.users.list).toHaveBeenCalledTimes(2);
  });

  it('starts an invite as a viewer, checks the name as setup does, and shows a taken name in the dialog', async () => {
    mocks.users.invite.mockRejectedValue(defined('USERNAME_TAKEN'));
    show();
    await screen.findByRole('region', { name: 'Accounts' });
    fireEvent.click(screen.getByRole('button', { name: 'Invite user' }));
    const dialog = screen.getByRole('dialog', { name: 'Invite a user' });
    expect(
      (within(dialog).getByRole('radio', { name: /^Viewer/ }) as HTMLInputElement).checked,
    ).toBe(true);
    const name = within(dialog).getByLabelText(/^User name/);
    fireEvent.change(name, { target: { value: 'two words' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create invite link' }));
    expect(within(dialog).getByText(/Use 1 to 64 letters/)).toBeTruthy();
    expect(mocks.users.invite).not.toHaveBeenCalled();
    fireEvent.change(name, { target: { value: 'sam' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create invite link' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe(
      'Another account already has this user name',
    );
  });

  it('asks first for a reset link, revoking the API tokens unless unticked', async () => {
    mocks.users.issueLink.mockResolvedValue(issuedLink(managedUser(), 'reset', true));
    show();
    await screen.findByRole('region', { name: 'Accounts' });
    pick('sam', 'Password reset link');
    const dialog = screen.getByRole('dialog', { name: 'Password reset link for sam' });
    const box = within(dialog).getByRole('checkbox', {
      name: "Also revoke this account's API tokens when the link is used",
    }) as HTMLInputElement;
    expect(box.checked).toBe(true);
    expect(mocks.users.issueLink).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create reset link' }));
    const reveal = await screen.findByRole('region', { name: 'Password reset link for sam' });
    expect(mocks.users.issueLink).toHaveBeenCalledWith({ id: 'u2', revokeTokens: true });
    expect(within(reveal).getByText(/signs them out everywhere else/)).toBeTruthy();
    expect(within(reveal).getByText(/revokes their API tokens/)).toBeTruthy();
  });

  it('keeps the API tokens when the box is unticked', async () => {
    mocks.users.issueLink.mockResolvedValue(issuedLink(managedUser(), 'reset'));
    show();
    await screen.findByRole('region', { name: 'Accounts' });
    pick('sam', 'Password reset link');
    const dialog = screen.getByRole('dialog', { name: 'Password reset link for sam' });
    fireEvent.click(within(dialog).getByRole('checkbox'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create reset link' }));
    const reveal = await screen.findByRole('region', { name: 'Password reset link for sam' });
    expect(mocks.users.issueLink).toHaveBeenCalledWith({ id: 'u2', revokeTokens: false });
    expect(within(reveal).queryByText(/revokes their API tokens/)).toBeNull();
  });

  it('changes a role, and shows the last-admin refusal in the dialog', async () => {
    mocks.users.setRole
      .mockRejectedValueOnce(defined('LAST_ADMIN'))
      .mockResolvedValueOnce(managedUser({ role: 'operator' }));
    show();
    await screen.findByRole('region', { name: 'Accounts' });
    pick('sam', 'Change role');
    const dialog = screen.getByRole('dialog', { name: 'Change the role of sam' });
    expect(
      (within(dialog).getByRole('radio', { name: /^Viewer/ }) as HTMLInputElement).checked,
    ).toBe(true);
    fireEvent.click(within(dialog).getByRole('radio', { name: /^Operator/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Change role' }));
    expect((await within(dialog).findByRole('alert')).textContent).toMatch(
      /^The server needs at least one enabled admin/,
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Change role' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(mocks.users.setRole).toHaveBeenLastCalledWith({ id: 'u2', role: 'operator' });
    expect(mocks.users.list).toHaveBeenCalledTimes(2);
  });

  it('disables after a danger confirmation that says what it does', async () => {
    mocks.users.disable.mockResolvedValue(managedUser({ status: 'disabled' }));
    show();
    await screen.findByRole('region', { name: 'Accounts' });
    pick('sam', 'Disable');
    const dialog = screen.getByRole('dialog', { name: 'Disable sam?' });
    expect(
      within(dialog).getByText(/signs sam out everywhere and stops their API tokens/),
    ).toBeTruthy();
    // A danger dialog starts on Cancel, never on the destructive button.
    expect(document.activeElement?.textContent).toBe('Cancel');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Disable' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(mocks.users.disable).toHaveBeenCalledWith({ id: 'u2' });
  });

  it('keeps a dialog open while its request is in flight', async () => {
    let finish: (u: unknown) => void = () => {};
    mocks.users.disable.mockReturnValue(new Promise((r) => (finish = r)));
    show();
    await screen.findByRole('region', { name: 'Accounts' });
    pick('sam', 'Disable');
    const dialog = screen.getByRole('dialog', { name: 'Disable sam?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Disable' }));
    const cancel = within(dialog).getByRole('button', { name: 'Cancel' }) as HTMLButtonElement;
    await waitFor(() => expect(cancel.disabled).toBe(true));
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.getByRole('dialog', { name: 'Disable sam?' })).toBeTruthy();
    finish(managedUser({ status: 'disabled' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('says when reloading the accounts fails, and keeps the table', async () => {
    mocks.users.enable.mockResolvedValue(managedUser({ id: 'u4', username: 'robin' }));
    show();
    await screen.findByRole('region', { name: 'Accounts' });
    mocks.users.list.mockRejectedValueOnce(new Error('offline'));
    pick('robin', 'Enable');
    expect((await screen.findByRole('alert')).textContent).toMatch(/Could not load the accounts/);
    expect(screen.getByRole('region', { name: 'Accounts' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('enables a disabled account at once', async () => {
    mocks.users.enable.mockResolvedValue(managedUser({ id: 'u4', username: 'robin' }));
    show();
    await screen.findByRole('region', { name: 'Accounts' });
    pick('robin', 'Enable');
    await waitFor(() => expect(mocks.users.enable).toHaveBeenCalledWith({ id: 'u4' }));
    await waitFor(() => expect(mocks.users.list).toHaveBeenCalledTimes(2));
  });

  it('says when the list could not load, and Try again loads it', async () => {
    mocks.users.list.mockRejectedValueOnce(new Error('offline'));
    show();
    expect((await screen.findByRole('alert')).textContent).toMatch(/^Could not load the accounts/);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('region', { name: 'Accounts' })).toBeTruthy();
  });

  it('saves how long new links stay valid', async () => {
    const saved = settingsFixture();
    saved.users.linkDays = { value: 3, default: 7, source: { kind: 'database' } };
    mocks.settings.update.mockResolvedValue(saved);
    show();
    const days = await screen.findByLabelText('Links stay valid for');
    fireEvent.change(days, { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.settings.update).toHaveBeenCalledWith({ userLinkDays: 3 }));
  });

  describe('with single sign-on', () => {
    /** The fixture with sam linked to single sign-on (and a password), and lee from the provider. */
    function ssoUsers() {
      const list = usersFixture();
      const sam = list.find((u) => u.username === 'sam');
      if (sam) sam.signInMethods = ['local', 'oidc'];
      list.push(
        managedUser({
          id: 'u5',
          username: 'lee',
          role: 'editor',
          roleSource: 'idp',
          signInMethods: ['oidc'],
        }),
      );
      return list;
    }

    beforeEach(() => {
      mocks.users.sso.mockResolvedValue(SSO);
      mocks.users.list.mockResolvedValue(ssoUsers());
    });

    it('says how each account signs in, and which roles the provider sets', async () => {
      show();
      await screen.findByRole('region', { name: 'Accounts' });
      expect(within(rowOf('sam')).getByText('Password, SSO')).toBeTruthy();
      expect(within(rowOf('admin')).getByText('Password')).toBeTruthy();
      expect(within(rowOf('kai')).getByText('None yet')).toBeTruthy();
      const lee = within(rowOf('lee'));
      expect(lee.getByText('SSO')).toBeTruthy();
      expect(lee.getByText('Editor')).toBeTruthy();
      expect(lee.getByText('From Home SSO')).toBeTruthy();
      expect(within(rowOf('sam')).queryByText('From Home SSO')).toBeNull();
    });

    it('offers a single sign-on link, and Remove SSO link for a linked account', async () => {
      show();
      await screen.findByRole('region', { name: 'Accounts' });
      fireEvent.click(screen.getByRole('button', { name: 'Actions for sam' }));
      expect(
        within(screen.getByRole('menu'))
          .getAllByRole('menuitem')
          .map((i) => i.textContent),
      ).toEqual([
        'Change role',
        'Password reset link',
        'Single sign-on link',
        'Remove SSO link',
        'Disable',
      ]);
    });

    it('invites with single sign-on when chosen, and with a password link by default', async () => {
      const ada = managedUser({ id: 'u9', username: 'ada', status: 'invited' });
      mocks.users.invite.mockResolvedValue(issuedLink(ada, 'invite', false, 'sso'));
      show();
      await screen.findByRole('region', { name: 'Accounts' });
      fireEvent.click(screen.getByRole('button', { name: 'Invite user' }));
      const dialog = screen.getByRole('dialog', { name: 'Invite a user' });
      expect(
        (within(dialog).getByRole('radio', { name: /^Password link/ }) as HTMLInputElement).checked,
      ).toBe(true);
      fireEvent.change(within(dialog).getByLabelText(/^User name/), { target: { value: 'ada' } });
      fireEvent.click(within(dialog).getByRole('radio', { name: /^Single sign-on/ }));
      expect(within(dialog).getByText(/The link lets them sign in with Home SSO/)).toBeTruthy();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Create invite link' }));
      const reveal = await screen.findByRole('region', { name: 'Invite link for ada' });
      expect(mocks.users.invite).toHaveBeenCalledWith({
        username: 'ada',
        role: 'viewer',
        method: 'sso',
      });
      expect(within(reveal).getByText(/links their single sign-on, no password/)).toBeTruthy();
    });

    it('offers no choice of sign-in without single sign-on', async () => {
      mocks.users.sso.mockResolvedValue(NO_SSO);
      show();
      await screen.findByRole('region', { name: 'Accounts' });
      fireEvent.click(screen.getByRole('button', { name: 'Invite user' }));
      const dialog = screen.getByRole('dialog', { name: 'Invite a user' });
      expect(within(dialog).queryByRole('radio', { name: /^Single sign-on/ })).toBeNull();
      expect(within(rowOf('sam')).queryByText('Password, SSO')).toBeTruthy();
    });

    it('makes a single sign-on link at once', async () => {
      mocks.users.issueLink.mockResolvedValue(issuedLink(managedUser(), 'reset', false, 'sso'));
      show();
      await screen.findByRole('region', { name: 'Accounts' });
      pick('sam', 'Single sign-on link');
      expect(
        await screen.findByRole('region', { name: 'Single sign-on link for sam' }),
      ).toBeTruthy();
      expect(mocks.users.issueLink).toHaveBeenCalledWith({ id: 'u2', method: 'sso' });
    });

    it('shows "Set by your identity provider" instead of the picker, and switches back', async () => {
      mocks.users.setRoleSource.mockResolvedValue(managedUser({ id: 'u5', roleSource: 'manual' }));
      show();
      await screen.findByRole('region', { name: 'Accounts' });
      pick('lee', 'Change role');
      const dialog = screen.getByRole('dialog', { name: 'Change the role of lee' });
      expect(within(dialog).getByText('Set by your identity provider')).toBeTruthy();
      expect(within(dialog).queryByRole('radio', { name: /^Editor/ })).toBeNull();
      fireEvent.click(within(dialog).getByRole('radio', { name: /^Set the role here/ }));
      expect(within(dialog).getByRole('radio', { name: /^Editor/ })).toBeTruthy();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Change role' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(mocks.users.setRoleSource).toHaveBeenCalledWith({ id: 'u5', source: 'manual' });
      expect(mocks.users.setRole).not.toHaveBeenCalled();
    });

    it('hands a role to the provider, or sets it by hand', async () => {
      mocks.users.setRoleSource.mockResolvedValue(managedUser({ roleSource: 'idp' }));
      show();
      await screen.findByRole('region', { name: 'Accounts' });
      pick('sam', 'Change role');
      const dialog = screen.getByRole('dialog', { name: 'Change the role of sam' });
      fireEvent.click(within(dialog).getByRole('radio', { name: /^Use groups from Home SSO/ }));
      expect(within(dialog).getByText(/changes at their next single sign-on/)).toBeTruthy();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Change role' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(mocks.users.setRoleSource).toHaveBeenCalledWith({ id: 'u2', source: 'idp' });
    });

    it('offers no role source without a role map', async () => {
      mocks.users.sso.mockResolvedValue({ ...SSO, rolesFromGroups: false });
      show();
      await screen.findByRole('region', { name: 'Accounts' });
      pick('sam', 'Change role');
      const dialog = screen.getByRole('dialog', { name: 'Change the role of sam' });
      expect(within(dialog).queryByRole('radio', { name: /^Use groups/ })).toBeNull();
    });

    it('removes an SSO link after a danger confirmation', async () => {
      mocks.users.unlinkSso.mockResolvedValue(managedUser({ id: 'u5', signInMethods: [] }));
      show();
      await screen.findByRole('region', { name: 'Accounts' });
      pick('lee', 'Remove SSO link');
      const dialog = screen.getByRole('dialog', { name: 'Remove the SSO link of lee?' });
      expect(within(dialog).getByText(/They have no password/)).toBeTruthy();
      expect(within(dialog).getByText(/Their role stays Editor/)).toBeTruthy();
      expect(document.activeElement?.textContent).toBe('Cancel');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Remove link' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(mocks.users.unlinkSso).toHaveBeenCalledWith({ id: 'u5' });
    });

    it('says when accounts are made at first sign-in', async () => {
      mocks.users.sso.mockResolvedValue({ ...SSO, autoCreate: true });
      show();
      expect(
        await screen.findByText(
          /Home SSO groups give a role gets an account at their first sign-in/,
        ),
      ).toBeTruthy();
    });
  });

  it('shows single sign-on read-only under "Set on the server", below the link days', async () => {
    const settings = settingsFixture();
    mocks.settings.get.mockResolvedValue({
      ...settings,
      users: { ...settings.users, sso: SSO_ON },
    });
    show();
    fireEvent.click(await screen.findByRole('button', { name: /Set on the server/ }));
    expect(screen.getByText('On: Sign in with Example SSO')).toBeTruthy();
    expect(screen.getByText('https://sso.example.com/realms/home')).toBeTruthy();
  });
});

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { SsoSettings } from '@transcoda/contract';
import { afterEach, describe, expect, it } from 'vitest';
import { SSO_OFF, SSO_ON } from '../testing.ts';
import { SsoServerValues } from './SsoServerValues.tsx';

afterEach(cleanup);

/** Renders the values and opens "Set on the server"; returns the open body. */
function show(sso: SsoSettings) {
  render(<SsoServerValues sso={sso} />);
  const toggle = screen.getByRole('button', { name: /Set on the server/ });
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(toggle);
  return within(document.getElementById(toggle.getAttribute('aria-controls') ?? '') as HTMLElement);
}

/** The text of the row labelled `label`. */
const row = (body: ReturnType<typeof show>, label: string) =>
  (body.getByText(label, { selector: '.setting-label' }).closest('.setting-row') as HTMLElement)
    .textContent ?? '';

describe('SsoServerValues', () => {
  it('says single sign-on is off, and nothing more, when no issuer is set', () => {
    const body = show(SSO_OFF);
    expect(row(body, 'Single sign-on')).toContain('Off: people sign in with a password');
    expect(row(body, 'Single sign-on')).toContain('set TRANSCODA_OIDC_ISSUER to change');
    expect(body.queryByText('Client ID')).toBeNull();
    expect(body.queryByText('Client secret')).toBeNull();
  });

  it('says an issuer without TRANSCODA_PUBLIC_URL leaves it off', () => {
    const body = show({
      ...SSO_ON,
      status: 'no-public-url',
    });
    expect(row(body, 'Single sign-on')).toContain(
      'Off: it also needs TRANSCODA_PUBLIC_URL, which makes its redirect URI',
    );
    expect(row(body, 'Provider')).toContain('https://sso.example.com/realms/home');
  });

  it('shows each TRANSCODA_OIDC_* value read-only, the secret only as set', () => {
    const body = show(SSO_ON);
    expect(row(body, 'Single sign-on')).toContain('On: Sign in with Example SSO');
    expect(row(body, 'Provider')).toContain('https://sso.example.com/realms/home');
    expect(row(body, 'Provider')).toContain('From TRANSCODA_OIDC_ISSUER');
    expect(row(body, 'Client ID')).toContain('transcoda');
    expect(row(body, 'Client secret')).toContain('Set');
    expect(row(body, 'Client secret')).toContain('From TRANSCODA_OIDC_CLIENT_SECRET_FILE');
    expect(row(body, 'Scopes')).toContain('openid profile email groups');
    expect(row(body, 'Roles from groups')).toContain('Admintc-admins');
    expect(row(body, 'Roles from groups')).toContain('Viewereveryone, family');
    expect(row(body, 'Roles from groups')).toContain('Groups are read from the groups claim');
    expect(row(body, 'Accounts at first sign-in')).toContain('On');
    expect(row(body, 'Signing out')).toContain('Also signs out of Example SSO');
    expect(row(body, 'Session length')).toContain('7 days');
    expect(row(body, 'Session length')).toContain('set TRANSCODA_OIDC_SESSION_DAYS to change');
    expect(body.queryByRole('textbox')).toBeNull();
    expect(body.queryByRole('button')).toBeNull();
  });

  it('says a group name is hidden when the server withholds it', () => {
    const body = show({
      ...SSO_ON,
      roleMap: {
        ...SSO_ON.roleMap,
        value: [
          { role: 'admin', groups: null },
          { role: 'viewer', groups: null },
        ],
      },
    });
    expect(row(body, 'Roles from groups')).toContain('AdminHidden: only admins see group names');
    expect(row(body, 'Roles from groups')).toContain('ViewerHidden: only admins see group names');
    expect(row(body, 'Roles from groups')).not.toContain('tc-admins');
  });

  it('words the defaults: a public client, manual roles, invite only, signing out here only', () => {
    const body = show({
      ...SSO_ON,
      clientSecret: {
        ...SSO_ON.clientSecret,
        variable: 'TRANSCODA_OIDC_CLIENT_SECRET',
        value: false,
        set: false,
      },
      roleMap: { ...SSO_ON.roleMap, value: null, set: false },
      autoCreate: { ...SSO_ON.autoCreate, value: false, set: false },
      logout: { ...SSO_ON.logout, value: 'local', set: false },
      sessionDays: { ...SSO_ON.sessionDays, value: 1, set: true },
    });
    expect(row(body, 'Client secret')).toContain('Not set: a public client');
    expect(row(body, 'Roles from groups')).toContain('Off: roles are set on this page');
    expect(row(body, 'Roles from groups')).not.toContain('claim');
    expect(row(body, 'Accounts at first sign-in')).toContain(
      'Off: only invited or linked accounts sign in',
    );
    expect(row(body, 'Signing out')).toContain('Ends the session here only');
    expect(row(body, 'Session length')).toContain('1 day');
    expect(row(body, 'Session length')).toContain('From TRANSCODA_OIDC_SESSION_DAYS');
  });
});

import type { SsoSettings } from '@transcoda/contract';
import { ROLES } from '@transcoda/shared';
import { type EnvSource, ServerValues, SettingRow } from '../SettingRow.tsx';

const envOf = (v: { variable: string; set: boolean }): EnvSource => ({
  kind: 'env',
  variable: v.variable,
  set: v.set,
});

/** How single sign-on stands, in words: on with its provider, off, or off for want of a public URL. */
function statusText(sso: SsoSettings): string {
  switch (sso.status) {
    case 'on':
      return `On: Sign in with ${sso.name.value}`;
    case 'off':
      return 'Off: people sign in with a password';
    case 'no-public-url':
      return 'Off: it also needs TRANSCODA_PUBLIC_URL, which makes its redirect URI';
  }
}

/**
 * In place of a role's group names, which the server sends only to a caller who manages users:
 * they show the directory's structure and which group grants admin.
 */
const GROUPS_HIDDEN = 'Hidden: only admins see group names';

/**
 * Single sign-on as the server's TRANSCODA_OIDC_* variables set it (docs/env.md), under "Set on
 * the server" on the Users page. Read-only: nothing about single sign-on is changed in the UI. The
 * client secret is only ever "Set" or "Not set".
 */
export function SsoServerValues({ sso }: { sso: SsoSettings }) {
  const roleMap = sso.roleMap.value;
  return (
    <ServerValues>
      <SettingRow
        label="Single sign-on"
        hint="Through one OpenID Connect provider, beside passwords"
        // When on, the Provider row below names the variable.
        source={sso.status === 'on' ? undefined : envOf(sso.issuer)}
      >
        {statusText(sso)}
      </SettingRow>
      {sso.status === 'off' ? null : (
        <>
          <SettingRow label="Provider" hint="Its issuer URL" source={envOf(sso.issuer)}>
            <span className="mono">{sso.issuer.value}</span>
          </SettingRow>
          <SettingRow label="Client ID" source={envOf(sso.clientId)}>
            <span className="mono">{sso.clientId.value}</span>
          </SettingRow>
          <SettingRow label="Client secret" source={envOf(sso.clientSecret)}>
            {sso.clientSecret.value ? 'Set' : 'Not set: a public client'}
          </SettingRow>
          <SettingRow label="Scopes" source={envOf(sso.scopes)}>
            <span className="mono">{sso.scopes.value.join(' ')}</span>
          </SettingRow>
          <SettingRow
            label="Roles from groups"
            hint={
              roleMap === null
                ? undefined
                : `Groups are read from the ${sso.groupsClaim.value} claim`
            }
            source={envOf(sso.roleMap)}
          >
            {roleMap === null ? (
              'Off: roles are set on this page'
            ) : (
              <ul className="setting-hosts">
                {roleMap.map((entry) => (
                  <li key={entry.role}>
                    <span>{ROLES[entry.role].label}</span>
                    {entry.groups === null ? (
                      <span>{GROUPS_HIDDEN}</span>
                    ) : (
                      <span className="mono">{entry.groups.join(', ')}</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </SettingRow>
          <SettingRow label="Accounts at first sign-in" source={envOf(sso.autoCreate)}>
            {sso.autoCreate.value ? 'On' : 'Off: only invited or linked accounts sign in'}
          </SettingRow>
          <SettingRow label="Signing out" source={envOf(sso.logout)}>
            {sso.logout.value === 'idp'
              ? `Also signs out of ${sso.name.value}`
              : 'Ends the session here only'}
          </SettingRow>
          <SettingRow
            label="Session length"
            hint="A single sign-on session is not extended while in use"
            source={envOf(sso.sessionDays)}
          >
            {sso.sessionDays.value === 1 ? '1 day' : `${sso.sessionDays.value} days`}
          </SettingRow>
        </>
      )}
    </ServerValues>
  );
}

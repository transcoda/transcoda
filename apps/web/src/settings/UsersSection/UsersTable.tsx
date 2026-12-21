import type { ManagedUser, UserStatus } from '@transcoda/contract';
import { ROLES } from '@transcoda/shared';
import { StatusChip } from '../../components/Chips.tsx';
import type { IconName } from '../../components/Icon.tsx';
import { RowMenu, type RowMenuItem } from '../../components/RowMenu.tsx';
import { fmtAgo, fmtDate, fmtFull, fmtWhen } from '../../lib/time.ts';

const STATUS: Record<
  UserStatus,
  { word: string; tone: 'ok' | 'neutral' | 'warning'; icon: IconName }
> = {
  active: { word: 'Active', tone: 'ok', icon: 'check' },
  invited: { word: 'Invited', tone: 'warning', icon: 'clock' },
  disabled: { word: 'Disabled', tone: 'neutral', icon: 'lock' },
};

export interface UserActions {
  changeRole(user: ManagedUser, button: HTMLButtonElement | null): void;
  issueLink(user: ManagedUser, button: HTMLButtonElement | null): void;
  issueSsoLink(user: ManagedUser): void;
  unlinkSso(user: ManagedUser, button: HTMLButtonElement | null): void;
  disable(user: ManagedUser, button: HTMLButtonElement | null): void;
  enable(user: ManagedUser): void;
}

/** How an account signs in, in words: "Password", "SSO", both, or nothing yet. */
export function signInText(methods: readonly string[]): string | null {
  const words = [
    ...(methods.includes('local') ? ['Password'] : []),
    ...(methods.includes('oidc') ? ['SSO'] : []),
  ];
  return words.length === 0 ? null : words.join(', ');
}

/**
 * The row's menu: what an admin can do to another account in its state. `provider`: the single
 * sign-on provider's name, when there is one.
 */
function itemsFor(user: ManagedUser, actions: UserActions, provider: string | null): RowMenuItem[] {
  if (user.status === 'disabled') {
    return [{ label: 'Enable', icon: 'check', onSelect: () => actions.enable(user) }];
  }
  const items: RowMenuItem[] = [
    { label: 'Change role', icon: 'pencil', onSelect: (b) => actions.changeRole(user, b) },
    {
      label: user.status === 'invited' ? 'New invite link' : 'Password reset link',
      icon: 'link',
      onSelect: (b) => actions.issueLink(user, b),
    },
  ];
  if (provider !== null) {
    items.push({
      label: 'Single sign-on link',
      icon: 'link',
      onSelect: () => actions.issueSsoLink(user),
    });
  }
  if (user.signInMethods.includes('oidc')) {
    items.push({
      label: 'Remove SSO link',
      icon: 'cross',
      danger: true,
      onSelect: (b) => actions.unlinkSso(user, b),
    });
  }
  items.push({
    label: 'Disable',
    icon: 'lock',
    danger: true,
    onSelect: (b) => actions.disable(user, b),
  });
  return items;
}

function When({ iso, children }: { iso: string; children: string }) {
  return (
    <time dateTime={iso} title={fmtFull(iso)}>
      {children}
    </time>
  );
}

/**
 * The accounts: name, role (and whether the provider sets it), status (and an open link's
 * expiry), how it signs in, last sign-in, created.
 */
export function UsersTable({
  users,
  meId,
  now,
  actions,
  provider = null,
}: {
  users: readonly ManagedUser[];
  meId: string | null;
  now: Date;
  actions: UserActions;
  /** The single sign-on provider's name; null when single sign-on is not set up. */
  provider?: string | null;
}) {
  return (
    <section className="panel users-table" aria-label="Accounts">
      <table>
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col">Role</th>
            <th scope="col">Status</th>
            <th scope="col">Sign-in</th>
            <th scope="col">Last sign-in</th>
            <th scope="col">Created</th>
            <th scope="col">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {users.map((u) => {
            const me = u.id === meId;
            const status = STATUS[u.status];
            const methods = signInText(u.signInMethods);
            return (
              <tr key={u.id} className={u.status === 'disabled' ? 'is-disabled' : undefined}>
                <td className="users-name">
                  <span>{u.username}</span>
                  {me ? <span className="new-tag">You</span> : null}
                </td>
                <td className="users-role">
                  <span>{ROLES[u.role].label}</span>
                  {u.roleSource === 'idp' ? (
                    <span className="users-sub">{`From ${provider ?? 'the identity provider'}`}</span>
                  ) : null}
                </td>
                <td className="users-status">
                  <StatusChip tone={status.tone} icon={status.icon}>
                    {status.word}
                  </StatusChip>
                  {u.link ? (
                    <span className="users-sub">
                      {`${u.link.method === 'sso' ? 'SSO link' : u.link.kind === 'reset' ? 'Reset link' : 'Link'} expires `}
                      <When iso={u.link.expiresAt}>{fmtWhen(u.link.expiresAt, now)}</When>
                    </span>
                  ) : null}
                </td>
                <td
                  className={methods ? 'users-methods' : 'users-methods faint'}
                  data-label="Sign-in"
                >
                  {methods ?? 'None yet'}
                </td>
                <td
                  className={u.lastSignInAt ? 'users-when' : 'users-when faint'}
                  data-label="Last sign-in"
                >
                  {u.lastSignInAt ? (
                    <When iso={u.lastSignInAt}>{fmtAgo(u.lastSignInAt, now)}</When>
                  ) : (
                    'Never'
                  )}
                </td>
                <td className="users-when" data-label="Created">
                  <When iso={u.createdAt}>{fmtDate(u.createdAt)}</When>
                </td>
                <td className="users-action">
                  {me ? (
                    <span className="users-sub">Your own account</span>
                  ) : (
                    <RowMenu name={u.username} items={itemsFor(u, actions, provider)} />
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

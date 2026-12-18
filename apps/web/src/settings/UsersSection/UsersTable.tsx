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
  disable(user: ManagedUser, button: HTMLButtonElement | null): void;
  enable(user: ManagedUser): void;
}

/** The row's menu: what an admin can do to another account in its state. */
function itemsFor(user: ManagedUser, actions: UserActions): RowMenuItem[] {
  if (user.status === 'disabled') {
    return [{ label: 'Enable', icon: 'check', onSelect: () => actions.enable(user) }];
  }
  return [
    {
      label: 'Change role',
      icon: 'pencil',
      onSelect: (b) => actions.changeRole(user, b),
    },
    {
      label: user.status === 'invited' ? 'New invite link' : 'Password reset link',
      icon: 'link',
      onSelect: (b) => actions.issueLink(user, b),
    },
    { label: 'Disable', icon: 'lock', danger: true, onSelect: (b) => actions.disable(user, b) },
  ];
}

function When({ iso, children }: { iso: string; children: string }) {
  return (
    <time dateTime={iso} title={fmtFull(iso)}>
      {children}
    </time>
  );
}

/** The accounts: name, role, status (and an open link's expiry), last sign-in, created. */
export function UsersTable({
  users,
  meId,
  now,
  actions,
}: {
  users: readonly ManagedUser[];
  meId: string | null;
  now: Date;
  actions: UserActions;
}) {
  return (
    <section className="panel users-table" aria-label="Accounts">
      <table>
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col">Role</th>
            <th scope="col">Status</th>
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
            return (
              <tr key={u.id} className={u.status === 'disabled' ? 'is-disabled' : undefined}>
                <td className="users-name">
                  <span>{u.username}</span>
                  {me ? <span className="new-tag">You</span> : null}
                </td>
                <td className="users-role">{ROLES[u.role].label}</td>
                <td className="users-status">
                  <StatusChip tone={status.tone} icon={status.icon}>
                    {status.word}
                  </StatusChip>
                  {u.link ? (
                    <span className="users-sub">
                      {`${u.link.kind === 'reset' ? 'Reset link' : 'Link'} expires `}
                      <When iso={u.link.expiresAt}>{fmtWhen(u.link.expiresAt, now)}</When>
                    </span>
                  ) : null}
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
                    <RowMenu name={u.username} items={itemsFor(u, actions)} />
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

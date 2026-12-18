import type { ManagedUser, UserLinkIssued } from '@transcoda/contract';
import type { RoleId } from '@transcoda/shared';
import { type SubmitEvent, useId, useState } from 'react';
import { api, safe } from '../../api/client.ts';
import { describeError } from '../../api/errors.ts';
import { Dialog } from '../../components/Dialog.tsx';
import { RequiredMark } from '../../components/Form.tsx';
import { Icon } from '../../components/Icon.tsx';
import { RolePicker } from './RolePicker.tsx';

/** The same rule as setup's user name (`UsernameSchema`). */
const USERNAME_RE = /^[a-z0-9._-]+$/i;

/** What a refused change says: the contract's words for the account errors, else the server's. */
export function userErrorText(err: unknown): string {
  const { code, message } = describeError(err);
  if (code === 'USERNAME_TAKEN') return 'Another account already has this user name';
  if (code === 'LAST_ADMIN') {
    return 'The server needs at least one enabled admin. Make another account an admin first.';
  }
  if (code === 'USER_DISABLED') return 'This account is disabled. Enable it first.';
  return message;
}

function DialogError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div className="alert alert-danger" role="alert">
      <Icon name="cross" round />
      <span>{message}</span>
    </div>
  );
}

/** "Invite user": a user name and a role; the answer carries the link, shown once. */
export function InviteDialog({
  open,
  onClose,
  onInvited,
}: {
  open: boolean;
  onClose(): void;
  onInvited(issued: UserLinkIssued): void;
}) {
  const id = useId();
  const [username, setUsername] = useState('');
  const [role, setRole] = useState<RoleId>('viewer');
  const [error, setError] = useState<string | null>(null);
  const [nameIssue, setNameIssue] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function close() {
    // A request in flight finishes in this dialog: it can't close and reopen for someone else.
    if (busy) return;
    setUsername('');
    setRole('viewer');
    setError(null);
    setNameIssue(null);
    onClose();
  }

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    const name = username.trim();
    if (name === '' || name.length > 64 || !USERNAME_RE.test(name)) {
      setNameIssue('Use 1 to 64 letters, digits, dots, dashes or underscores');
      return;
    }
    setNameIssue(null);
    setError(null);
    setBusy(true);
    const [err, out] = await safe(api.users.invite({ username: name, role }));
    setBusy(false);
    if (err || !out) {
      setError(userErrorText(err));
      return;
    }
    setUsername('');
    setRole('viewer');
    onInvited(out);
  }

  return (
    <Dialog
      open={open}
      title="Invite a user"
      onClose={close}
      footer={
        <>
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button type="submit" form={`${id}-form`} className="btn btn-primary" disabled={busy}>
            Create invite link
          </button>
        </>
      }
    >
      <form id={`${id}-form`} className="user-form" noValidate onSubmit={submit}>
        <p>
          The link lets them choose their own password. It works once and expires; you can make a
          new one any time.
        </p>
        <div className="field">
          <label htmlFor={`${id}-name`}>
            User name
            <RequiredMark />
          </label>
          <input
            id={`${id}-name`}
            className="input"
            autoComplete="off"
            aria-required
            maxLength={64}
            aria-invalid={nameIssue ? true : undefined}
            aria-describedby={nameIssue ? `${id}-issue` : undefined}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
          {nameIssue ? (
            <p id={`${id}-issue`} className="tc-field-issue">
              <Icon name="alert" size={14} round />
              {nameIssue}
            </p>
          ) : null}
        </div>
        <RolePicker value={role} onChange={setRole} />
        <DialogError message={error} />
      </form>
    </Dialog>
  );
}

/** "Change role": the account's role, checked against the last admin by the server. */
export function RoleDialog({
  user,
  onClose,
  onChanged,
  returnFocusTo,
}: {
  user: ManagedUser | null;
  onClose(): void;
  onChanged(): void;
  returnFocusTo: HTMLElement | null;
}) {
  const id = useId();
  const [role, setRole] = useState<RoleId | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const chosen = role ?? user?.role ?? 'viewer';

  function close() {
    if (busy) return;
    setRole(null);
    setError(null);
    onClose();
  }

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    if (!user) return;
    if (chosen === user.role) {
      close();
      return;
    }
    setBusy(true);
    setError(null);
    const [err] = await safe(api.users.setRole({ id: user.id, role: chosen }));
    setBusy(false);
    if (err) {
      setError(userErrorText(err));
      return;
    }
    setRole(null);
    onChanged();
  }

  return (
    <Dialog
      open={user !== null}
      title={user ? `Change the role of ${user.username}` : 'Change role'}
      onClose={close}
      returnFocusTo={returnFocusTo}
      footer={
        <>
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button type="submit" form={`${id}-form`} className="btn btn-primary" disabled={busy}>
            Change role
          </button>
        </>
      }
    >
      <form id={`${id}-form`} className="user-form" noValidate onSubmit={submit}>
        <p>
          The new role applies from their next request, to their sessions and their API tokens
          alike.
        </p>
        <RolePicker value={chosen} onChange={setRole} />
        <DialogError message={error} />
      </form>
    </Dialog>
  );
}

/**
 * "Password reset link": a new link for an account that has a password. Revoking the account's
 * API tokens when the link is used is on by default: a reset often follows a leak.
 */
export function ResetLinkDialog({
  user,
  onClose,
  onIssued,
  returnFocusTo,
}: {
  user: ManagedUser | null;
  onClose(): void;
  onIssued(issued: UserLinkIssued): void;
  returnFocusTo: HTMLElement | null;
}) {
  const id = useId();
  const [revokeTokens, setRevokeTokens] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function close() {
    if (busy) return;
    setRevokeTokens(true);
    setError(null);
    onClose();
  }

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    if (!user) return;
    setBusy(true);
    setError(null);
    const [err, out] = await safe(api.users.issueLink({ id: user.id, revokeTokens }));
    setBusy(false);
    if (err || !out) {
      setError(userErrorText(err));
      return;
    }
    setRevokeTokens(true);
    onIssued(out);
  }

  return (
    <Dialog
      open={user !== null}
      title={user ? `Password reset link for ${user.username}` : 'Password reset link'}
      onClose={close}
      returnFocusTo={returnFocusTo}
      footer={
        <>
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button type="submit" form={`${id}-form`} className="btn btn-primary" disabled={busy}>
            Create reset link
          </button>
        </>
      }
    >
      <form id={`${id}-form`} className="user-form" noValidate onSubmit={submit}>
        <p>
          The link lets them choose a new password. Using it signs them out everywhere else. It
          works once and replaces any link they had.
        </p>
        <div className="field">
          <label className="setting-check">
            <input
              type="checkbox"
              checked={revokeTokens}
              aria-describedby={`${id}-hint`}
              onChange={(e) => setRevokeTokens(e.target.checked)}
            />
            <span>Also revoke this account's API tokens when the link is used</span>
          </label>
          <span id={`${id}-hint`} className="field-hint">
            Scripts and agents using them stop working until it makes new ones. Leave it on if a
            password or token may have leaked.
          </span>
        </div>
        <DialogError message={error} />
      </form>
    </Dialog>
  );
}

/** "Disable": the danger confirmation. */
export function DisableDialog({
  user,
  onClose,
  onDisabled,
  returnFocusTo,
}: {
  user: ManagedUser | null;
  onClose(): void;
  onDisabled(): void;
  returnFocusTo: HTMLElement | null;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function close() {
    if (busy) return;
    setError(null);
    onClose();
  }

  async function confirm() {
    if (!user) return;
    setBusy(true);
    setError(null);
    const [err] = await safe(api.users.disable({ id: user.id }));
    setBusy(false);
    if (err) {
      setError(userErrorText(err));
      return;
    }
    onDisabled();
  }

  return (
    <Dialog
      open={user !== null}
      tone="danger"
      title={user ? `Disable ${user.username}?` : 'Disable'}
      onClose={close}
      returnFocusTo={returnFocusTo}
      footer={
        <>
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-danger"
            disabled={busy}
            onClick={() => void confirm()}
          >
            Disable
          </button>
        </>
      }
    >
      <p>
        {user
          ? `This signs ${user.username} out everywhere and stops their API tokens and any open link. Their name stays on what they did. You can enable the account again later.`
          : null}
      </p>
      <DialogError message={error} />
    </Dialog>
  );
}

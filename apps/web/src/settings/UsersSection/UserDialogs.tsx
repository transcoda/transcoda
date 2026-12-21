import type { ManagedUser, UserLinkIssued } from '@transcoda/contract';
import { ROLES, type RoleId, type UserLinkMethod } from '@transcoda/shared';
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

/** A choice of two or more, each with a line saying what it means (the role picker's look). */
function Choices<T extends string>({
  legend,
  value,
  options,
  onChange,
}: {
  legend: string;
  value: T;
  options: readonly { value: T; label: string; hint: string }[];
  onChange(value: T): void;
}) {
  const id = useId();
  return (
    <fieldset className="role-picker">
      <legend className="field-label">{legend}</legend>
      {options.map((o) => (
        <label key={o.value} className="role-choice">
          <input
            type="radio"
            name={id}
            value={o.value}
            checked={value === o.value}
            aria-describedby={`${id}-${o.value}`}
            onChange={() => onChange(o.value)}
          />
          <span>
            <span className="role-choice-label">{o.label}</span>
            <span id={`${id}-${o.value}`} className="role-choice-hint">
              {o.hint}
            </span>
          </span>
        </label>
      ))}
    </fieldset>
  );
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

/**
 * "Invite user": a user name, a role and, when single sign-on is set up, how they sign in (a
 * password link, or single sign-on with no password); the answer carries the link, shown once.
 */
export function InviteDialog({
  open,
  onClose,
  onInvited,
  provider = null,
}: {
  open: boolean;
  onClose(): void;
  onInvited(issued: UserLinkIssued): void;
  /** The single sign-on provider's name; null when single sign-on is not set up. */
  provider?: string | null;
}) {
  const id = useId();
  const [username, setUsername] = useState('');
  const [role, setRole] = useState<RoleId>('viewer');
  const [method, setMethod] = useState<UserLinkMethod>('password');
  const sso = provider !== null && method === 'sso';
  const [error, setError] = useState<string | null>(null);
  const [nameIssue, setNameIssue] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function close() {
    // A request in flight finishes in this dialog: it can't close and reopen for someone else.
    if (busy) return;
    setUsername('');
    setRole('viewer');
    setMethod('password');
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
    const [err, out] = await safe(
      api.users.invite({ username: name, role, ...(sso ? { method: 'sso' as const } : {}) }),
    );
    setBusy(false);
    if (err || !out) {
      setError(userErrorText(err));
      return;
    }
    setUsername('');
    setRole('viewer');
    setMethod('password');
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
          {sso
            ? `The link lets them sign in with ${provider}, which links their account there. They get no password. It works once and expires; you can make a new one any time.`
            : 'The link lets them choose their own password. It works once and expires; you can make a new one any time.'}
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
        {provider !== null ? (
          <Choices<UserLinkMethod>
            legend="How they sign in"
            value={method}
            onChange={setMethod}
            options={[
              {
                value: 'password',
                label: 'Password link',
                hint: 'They choose a password with the link',
              },
              {
                value: 'sso',
                label: 'Single sign-on',
                hint: `They sign in with ${provider} and get no password`,
              },
            ]}
          />
        ) : null}
        <RolePicker value={role} onChange={setRole} />
        <DialogError message={error} />
      </form>
    </Dialog>
  );
}

/**
 * "Change role": the account's role, checked against the last admin by the server. With roles from
 * groups (`TRANSCODA_OIDC_ROLE_MAP`), or for an account whose role already comes from there, it
 * also says where the role comes from: set here, or by the provider's groups at each sign-in, in
 * which case the picker gives way to "Set by your identity provider".
 */
export function RoleDialog({
  user,
  onClose,
  onChanged,
  returnFocusTo,
  provider = null,
  rolesFromGroups = false,
}: {
  user: ManagedUser | null;
  onClose(): void;
  onChanged(): void;
  returnFocusTo: HTMLElement | null;
  /** The single sign-on provider's name; null when single sign-on is not set up. */
  provider?: string | null;
  /** The server has a role map, so roles can come from groups. */
  rolesFromGroups?: boolean;
}) {
  const id = useId();
  const [role, setRole] = useState<RoleId | null>(null);
  const [source, setSource] = useState<'manual' | 'idp' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const chosen = role ?? user?.role ?? 'viewer';
  const was = user?.roleSource ?? 'manual';
  const from = source ?? was;
  const offerSource = rolesFromGroups || was === 'idp';
  const name = provider ?? 'your identity provider';

  function close() {
    if (busy) return;
    setRole(null);
    setSource(null);
    setError(null);
    onClose();
  }

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    if (!user) return;
    let call: Promise<unknown> | null = null;
    if (from === 'idp') {
      if (was !== 'idp') call = api.users.setRoleSource({ id: user.id, source: 'idp' });
    } else if (chosen !== user.role) {
      // A role chosen here is set by hand from now on.
      call = api.users.setRole({ id: user.id, role: chosen });
    } else if (was === 'idp') {
      call = api.users.setRoleSource({ id: user.id, source: 'manual' });
    }
    if (call === null) {
      close();
      return;
    }
    setBusy(true);
    setError(null);
    const [err] = await safe(call);
    setBusy(false);
    if (err) {
      setError(userErrorText(err));
      return;
    }
    setRole(null);
    setSource(null);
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
        {offerSource ? (
          <Choices<'manual' | 'idp'>
            legend="Where the role comes from"
            value={from}
            onChange={setSource}
            options={[
              { value: 'manual', label: 'Set the role here', hint: 'You choose it below' },
              {
                value: 'idp',
                label: `Use groups from ${name}`,
                hint: 'Their groups set it at each single sign-on, the most powerful one first',
              },
            ]}
          />
        ) : null}
        {from === 'idp' ? (
          <div className="role-from-provider" role="note">
            <span className="role-choice-label">Set by your identity provider</span>
            <span className="role-choice-hint">
              {was === 'idp'
                ? `${ROLES[user?.role ?? 'viewer'].label} now, from their groups at their last sign-in. A sign-in whose groups give no role is refused.`
                : `It changes at their next single sign-on. Until then it stays ${ROLES[user?.role ?? 'viewer'].label}. A sign-in whose groups give no role is refused.`}
            </span>
          </div>
        ) : (
          <RolePicker value={chosen} onChange={setRole} />
        )}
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
            password or token may have leaked. A worker's token is not one of them: remove the
            worker under Settings → Workers to revoke it.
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

/** "Remove SSO link": the danger confirmation; the account's single sign-on sessions end. */
export function UnlinkSsoDialog({
  user,
  onClose,
  onRemoved,
  returnFocusTo,
  provider = null,
}: {
  user: ManagedUser | null;
  onClose(): void;
  onRemoved(): void;
  returnFocusTo: HTMLElement | null;
  provider?: string | null;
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
    const [err] = await safe(api.users.unlinkSso({ id: user.id }));
    setBusy(false);
    if (err) {
      setError(userErrorText(err));
      return;
    }
    onRemoved();
  }

  const name = provider ?? 'single sign-on';
  const parts = user
    ? [
        `${user.username} can no longer sign in with ${name}, and their single sign-on sessions end now.`,
        user.signInMethods.includes('local')
          ? 'Their password keeps working.'
          : "They have no password, so they can't sign in until you give them a new link.",
        user.roleSource === 'idp'
          ? `Their role stays ${ROLES[user.role].label} and is set here from now on.`
          : null,
      ]
    : [];

  return (
    <Dialog
      open={user !== null}
      tone="danger"
      title={user ? `Remove the SSO link of ${user.username}?` : 'Remove SSO link'}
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
            Remove link
          </button>
        </>
      }
    >
      <p>{parts.filter((p) => p !== null).join(' ')}</p>
      <DialogError message={error} />
    </Dialog>
  );
}

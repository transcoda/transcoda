import type { ManagedUser, UserLinkIssued } from '@transcoda/contract';
import { USER_LINK_DAYS_MAX, USER_LINK_DAYS_MIN } from '@transcoda/shared';
import { useId, useState } from 'react';
import { api, safe } from '../../api/client.ts';
import { describeError } from '../../api/errors.ts';
import { useCurrentUser } from '../../auth/use-auth.ts';
import { Icon } from '../../components/Icon.tsx';
import { Loading } from '../../components/Loading.tsx';
import { useAsync } from '../../hooks/use-async.ts';
import {
  type Draft,
  FormError,
  type Issues,
  NumberField,
  SaveRow,
  SectionStatus,
  useSettingsForm,
  wholeNumberIssue,
} from '../SectionForm.tsx';
import { SettingRow, shownSource } from '../SettingRow.tsx';
import { LinkReveal } from './LinkReveal.tsx';
import { SsoServerValues } from './SsoServerValues.tsx';
import {
  DisableDialog,
  InviteDialog,
  ResetLinkDialog,
  RoleDialog,
  UnlinkSsoDialog,
  userErrorText,
} from './UserDialogs.tsx';
import { UsersTable } from './UsersTable.tsx';

interface LinkDaysDraft extends Draft {
  linkDays: string | number;
}

const LINK_DAYS = { min: USER_LINK_DAYS_MIN, max: USER_LINK_DAYS_MAX } as const;

function checkLinkDays(d: LinkDaysDraft): Issues<LinkDaysDraft> {
  const issue = wholeNumberIssue(d.linkDays, LINK_DAYS.min, LINK_DAYS.max);
  return issue ? { linkDays: issue } : {};
}

/**
 * "Links stay valid for": how long a new invite or reset link can be used; then, read-only, single
 * sign-on as the server's environment sets it.
 */
function LinkDaysForm() {
  const id = useId();
  const form = useSettingsForm<LinkDaysDraft>({
    draftOf: (s) => ({ linkDays: s.users.linkDays.value }),
    inputOf: (d) => ({ userLinkDays: Number(d.linkDays) }),
    check: checkLinkDays,
    fieldOf: { userLinkDays: 'linkDays' },
  });
  const { settings, draft } = form;
  if (!settings || !draft) return <SectionStatus loaded={false} error={form.loadError} />;
  return (
    <>
      <form
        className="settings-form users-link-days"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void form.save();
        }}
      >
        <SettingRow
          label="Links stay valid for"
          hint="For invite and password-reset links made from now on"
          source={shownSource(settings.users.linkDays)}
          htmlFor={`${id}-days`}
        >
          <NumberField
            id={`${id}-days`}
            value={draft.linkDays}
            {...LINK_DAYS}
            unit="days"
            hinted
            issue={form.issues.linkDays}
            onChange={(v) => form.setField('linkDays', v)}
          />
        </SettingRow>
        <FormError message={form.formError} />
        <SaveRow reason={null} disabled={!form.dirty} busy={form.busy} />
      </form>
      <SsoServerValues sso={settings.users.sso} />
    </>
  );
}

/**
 * Settings → Users (admins only): the accounts with their role, status and sign-in methods;
 * invite (with a password link or single sign-on), change a role or where it comes from, issue a
 * new invite, password-reset or single sign-on link, remove an SSO link, disable and enable. A
 * link is shown once.
 * Your own account has no actions here: another admin changes your role, and your password is
 * under Account.
 */
export function UsersSection() {
  const { data, error: loadError, loading, reload } = useAsync(() => api.users.list(), []);
  // Single sign-on, when set up: the provider's name, roles from groups, accounts at first sign-in.
  // Without it (or while it loads) the page offers what it always did.
  const { data: sso } = useAsync(() => api.users.sso(), []);
  const provider = sso?.provider ?? null;
  const me = useCurrentUser();
  const [inviting, setInviting] = useState(false);
  const [issued, setIssued] = useState<UserLinkIssued | null>(null);
  const [roleOf, setRoleOf] = useState<ManagedUser | null>(null);
  const [disabling, setDisabling] = useState<ManagedUser | null>(null);
  const [resetting, setResetting] = useState<ManagedUser | null>(null);
  const [unlinking, setUnlinking] = useState<ManagedUser | null>(null);
  const [menuButton, setMenuButton] = useState<HTMLButtonElement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const now = new Date();

  async function issueLink(user: ManagedUser, method: 'password' | 'sso' = 'password') {
    setError(null);
    const [err, out] = await safe(
      api.users.issueLink({ id: user.id, ...(method === 'sso' ? { method } : {}) }),
    );
    if (err || !out) setError(`Could not make a link for ${user.username}: ${userErrorText(err)}`);
    else setIssued(out);
    reload();
  }

  async function enable(user: ManagedUser) {
    setError(null);
    const [err] = await safe(api.users.enable({ id: user.id }));
    if (err) setError(`Could not enable ${user.username}: ${userErrorText(err)}`);
    reload();
  }

  return (
    <div className="users">
      <p className="section-intro">
        Everyone who signs in to this server. A role decides what an account may do; an API token
        never does more than its owner's role. Disabling an account keeps its name on what it did.
        {provider !== null && sso?.autoCreate
          ? ` Anyone whose ${provider} groups give a role gets an account at their first sign-in.`
          : ''}
      </p>

      <div className="users-head">
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => {
            setError(null);
            setInviting(true);
          }}
        >
          <Icon name="plus" size={16} />
          Invite user
        </button>
      </div>

      {error ? (
        <div className="alert alert-danger" role="alert">
          <Icon name="cross" round />
          <span>{error}</span>
        </div>
      ) : null}

      {issued ? (
        // Keyed by the link, so "Copied" never carries over to a newer link.
        <LinkReveal key={issued.link.token} issued={issued} onDone={() => setIssued(null)} />
      ) : null}

      {loadError ? (
        // Also after a reload fails: the table below may then be out of date.
        <div className="users-load-failed">
          <div className="alert alert-danger" role="alert">
            <Icon name="cross" round />
            <span>{`Could not load the accounts: ${describeError(loadError).message}`}</span>
          </div>
          <button type="button" className="btn btn-secondary" onClick={reload}>
            Try again
          </button>
        </div>
      ) : null}
      {loadError && !data ? null : loading && !data ? (
        <Loading />
      ) : (
        <UsersTable
          users={data ?? []}
          meId={me?.id ?? null}
          now={now}
          provider={provider}
          actions={{
            changeRole: (u, b) => {
              setMenuButton(b);
              setRoleOf(u);
            },
            issueLink: (u, b) => {
              // A reset asks first (whether to revoke the API tokens); an invite link has nothing to ask.
              if (u.status === 'invited') {
                void issueLink(u);
                return;
              }
              setError(null);
              setMenuButton(b);
              setResetting(u);
            },
            issueSsoLink: (u) => void issueLink(u, 'sso'),
            unlinkSso: (u, b) => {
              setError(null);
              setMenuButton(b);
              setUnlinking(u);
            },
            disable: (u, b) => {
              setMenuButton(b);
              setDisabling(u);
            },
            enable: (u) => void enable(u),
          }}
        />
      )}

      <LinkDaysForm />

      <InviteDialog
        open={inviting}
        provider={provider}
        onClose={() => setInviting(false)}
        onInvited={(out) => {
          setInviting(false);
          setIssued(out);
          reload();
        }}
      />
      <RoleDialog
        user={roleOf}
        provider={provider}
        rolesFromGroups={sso?.rolesFromGroups ?? false}
        returnFocusTo={menuButton}
        onClose={() => setRoleOf(null)}
        onChanged={() => {
          setRoleOf(null);
          reload();
        }}
      />
      <ResetLinkDialog
        user={resetting}
        returnFocusTo={menuButton}
        onClose={() => setResetting(null)}
        onIssued={(out) => {
          setResetting(null);
          setIssued(out);
          reload();
        }}
      />
      <UnlinkSsoDialog
        user={unlinking}
        provider={provider}
        returnFocusTo={menuButton}
        onClose={() => setUnlinking(null)}
        onRemoved={() => {
          setUnlinking(null);
          reload();
        }}
      />
      <DisableDialog
        user={disabling}
        returnFocusTo={menuButton}
        onClose={() => setDisabling(null)}
        onDisabled={() => {
          setDisabling(null);
          reload();
        }}
      />
    </div>
  );
}

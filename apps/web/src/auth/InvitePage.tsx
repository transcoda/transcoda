import type { UserLinkCheckOutput } from '@transcoda/contract';
import { useCallback, useEffect, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { api, isDefinedError, safe } from '../api/client.ts';
import { CredentialsForm } from '../components/CredentialsForm.tsx';
import { Icon } from '../components/Icon.tsx';
import { Loading } from '../components/Loading.tsx';
import { usePageTitle } from '../lib/page-title.ts';
import { fmtWhen } from '../lib/time.ts';
import { AuthLayout } from '../shell/AuthLayout.tsx';
import { useAuth } from './use-auth.ts';

/** The shape the server gives a link's secret (`UserLinkTokenSchema`); anything else is not one. */
const TOKEN_RE = /^tcl_[A-Za-z0-9_-]{43}$/;

/** One answer for every link that can't be used: it says nothing about the account. */
export const LINK_INVALID_TEXT = 'This link is no longer valid. Ask an admin for a new one.';

/** The link's secret from the address (`/invite#tcl_…`); the fragment is never sent to a server. */
function tokenOf(hash: string): string | null {
  const raw = hash.slice(1);
  return TOKEN_RE.test(raw) ? raw : null;
}

type Check =
  | { kind: 'checking' }
  | { kind: 'ok'; info: UserLinkCheckOutput }
  | { kind: 'invalid' }
  | { kind: 'wait'; seconds: number }
  | { kind: 'failed' }
  // The password is set and the link spent; only the session is left to load.
  | { kind: 'accepted'; loadFailed: boolean };

/**
 * An invite or password-reset link (`/invite#<token>`): it names the account, then sets its
 * password and signs it in. Open to anyone, signed in or not; a link that can't be used says so
 * the same way whatever the reason.
 */
export function InvitePage() {
  usePageTitle('Choose a password');
  const { refresh } = useAuth();
  const [, navigate] = useLocation();
  const [token] = useState(() => tokenOf(window.location.hash));
  // Read once: the secret then leaves the address bar and the history.
  useEffect(() => {
    if (window.location.hash !== '') {
      window.history.replaceState(window.history.state, '', window.location.pathname);
    }
  }, []);
  const [check, setCheck] = useState<Check>(() =>
    token === null ? { kind: 'invalid' } : { kind: 'checking' },
  );
  const [error, setError] = useState<string | null>(null);
  // Seconds left while rate limited after a submit; the form is locked until it reaches 0.
  const [wait, setWait] = useState(0);

  const run = useCallback(async () => {
    if (token === null) return;
    setCheck({ kind: 'checking' });
    const [err, info] = await safe(api.auth.linkInfo({ token }));
    if (!err && info) setCheck({ kind: 'ok', info });
    else if (isDefinedError(err) && err.code === 'LINK_INVALID') setCheck({ kind: 'invalid' });
    else if (isDefinedError(err) && err.code === 'RATE_LIMITED') {
      setCheck({ kind: 'wait', seconds: Math.max(1, Math.ceil(err.data.retryAfterSeconds)) });
    } else setCheck({ kind: 'failed' });
  }, [token]);

  useEffect(() => {
    void run();
  }, [run]);

  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  // After the link is used: load the new session. Retrying only this never reuses the link.
  async function enter() {
    setCheck({ kind: 'accepted', loadFailed: false });
    try {
      await refresh();
      navigate('/');
    } catch {
      setCheck({ kind: 'accepted', loadFailed: true });
    }
  }

  async function onSubmit({ password }: { username: string; password: string }) {
    if (token === null) return;
    setError(null);
    const [err] = await safe(api.auth.acceptLink({ token, password }));
    if (!err) {
      await enter();
    } else if (isDefinedError(err) && err.code === 'LINK_INVALID') {
      setCheck({ kind: 'invalid' });
    } else if (isDefinedError(err) && err.code === 'RATE_LIMITED') {
      setWait(Math.max(1, Math.ceil(err.data.retryAfterSeconds)));
    } else {
      setError("Couldn't set the password. Try again.");
    }
  }

  if (check.kind === 'ok') {
    const { info } = check;
    const reset = info.kind === 'reset';
    const locked = wait > 0;
    return (
      <AuthLayout>
        <CredentialsForm
          eyebrow={reset ? 'Password reset' : 'Invite'}
          title="Choose a password"
          intro={
            reset
              ? `A new password for ${info.username}. Setting it signs this account out everywhere else${info.revokeTokens ? ' and revokes its API tokens' : ''}. The link works once, until ${fmtWhen(info.expiresAt)}.`
              : `Your account on this server is ${info.username}. The link works once, until ${fmtWhen(info.expiresAt)}.`
          }
          fixedUsername={info.username}
          submitLabel={locked ? `Set password · wait ${wait} s` : 'Set password and sign in'}
          minPasswordLength={12}
          error={locked ? 'Too many attempts. Try again shortly.' : error}
          errorTone={locked ? 'warning' : 'danger'}
          locked={locked}
          onSubmit={onSubmit}
        />
      </AuthLayout>
    );
  }

  return (
    <AuthLayout>
      <div className="credentials">
        <div className="credentials-head">
          <h1>Choose a password</h1>
        </div>
        {check.kind === 'checking' || (check.kind === 'accepted' && !check.loadFailed) ? (
          <Loading />
        ) : check.kind === 'accepted' ? (
          <>
            <div className="alert alert-danger" role="alert">
              <Icon name="cross" round />
              <span>Your password is set, but loading your session failed.</span>
            </div>
            <button type="button" className="btn btn-secondary btn-lg" onClick={() => void enter()}>
              Try again
            </button>
          </>
        ) : check.kind === 'invalid' ? (
          <>
            <div className="alert alert-danger" role="alert">
              <Icon name="cross" round />
              <span>{LINK_INVALID_TEXT}</span>
            </div>
            <Link className="btn btn-secondary btn-lg" href="/login">
              Go to sign in
            </Link>
          </>
        ) : (
          <>
            <div
              className={`alert ${check.kind === 'wait' ? 'alert-warning' : 'alert-danger'}`}
              role="alert"
            >
              <Icon name={check.kind === 'wait' ? 'clock' : 'cross'} round />
              <span>
                {check.kind === 'wait'
                  ? `Too many attempts. Try again in ${check.seconds} s.`
                  : "Couldn't check the link."}
              </span>
            </div>
            <button type="button" className="btn btn-secondary btn-lg" onClick={() => void run()}>
              Try again
            </button>
          </>
        )}
      </div>
    </AuthLayout>
  );
}

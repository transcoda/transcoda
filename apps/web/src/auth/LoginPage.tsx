import { isSsoErrorCode, ssoStartPath } from '@transcoda/shared';
import { useEffect, useState } from 'react';
import { useLocation, useSearch } from 'wouter';
import { api, isDefinedError, safe } from '../api/client.ts';
import { CredentialsForm } from '../components/CredentialsForm.tsx';
import { Disclosure } from '../components/Disclosure.tsx';
import { Icon } from '../components/Icon.tsx';
import { usePageTitle } from '../lib/page-title.ts';
import { AuthLayout } from '../shell/AuthLayout.tsx';
import { ssoErrorText } from './sso-words.ts';
import { useAuth } from './use-auth.ts';

export function LoginPage() {
  usePageTitle('Sign in');
  const { refresh, sso } = useAuth();
  const [, navigate] = useLocation();
  const search = useSearch();
  const [error, setError] = useState<string | null>(null);
  const [wrong, setWrong] = useState(false);
  // Seconds left while rate limited; the form is locked until it reaches 0.
  const [wait, setWait] = useState(0);

  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  async function onSubmit(creds: { username: string; password: string }) {
    setError(null);
    setWrong(false);
    const [err] = await safe(api.auth.login(creds));
    if (!err) {
      try {
        await refresh();
        navigate('/');
      } catch {
        setError('Signed in, but loading your session failed. Reload the page.');
      }
    } else if (isDefinedError(err) && err.code === 'INVALID_CREDENTIALS') {
      setError('Wrong username or password.');
      setWrong(true);
    } else if (isDefinedError(err) && err.code === 'RATE_LIMITED') {
      setWait(Math.max(1, Math.ceil(err.data.retryAfterSeconds)));
    } else {
      setError("Couldn't sign in. Try again.");
    }
  }

  const locked = wait > 0;
  const form = (title: string | undefined) => (
    <CredentialsForm
      {...(title === undefined ? {} : { title })}
      submitLabel={locked ? `Sign in · wait ${wait} s` : 'Sign in'}
      minPasswordLength={1}
      error={locked ? 'Too many attempts. Try again shortly.' : error}
      errorTone={locked ? 'warning' : 'danger'}
      passwordInvalid={wrong && !locked}
      locked={locked}
      onSubmit={onSubmit}
    />
  );
  if (!sso) return <AuthLayout>{form('Sign in')}</AuthLayout>;

  const code = new URLSearchParams(search).get('sso');
  const ssoError = isSsoErrorCode(code) ? code : null;
  return (
    <AuthLayout>
      <div className="credentials sso-signin">
        <div className="credentials-head">
          <h1>Sign in</h1>
        </div>
        {ssoError ? (
          <div
            className={`alert alert-${ssoError === 'rate_limited' ? 'warning' : 'danger'}`}
            role="alert"
          >
            <Icon name={ssoError === 'rate_limited' ? 'clock' : 'cross'} round />
            <span>{ssoErrorText(ssoError, sso.name)}</span>
          </div>
        ) : null}
        {/* A navigation, not a fetch: the server sends the browser on to the provider. */}
        <a className="btn btn-primary btn-lg sso-button" href={ssoStartPath('signin')}>
          Sign in with {sso.name}
        </a>
        <Disclosure title="Sign in with a password" className="sso-password">
          {form(undefined)}
        </Disclosure>
      </div>
    </AuthLayout>
  );
}

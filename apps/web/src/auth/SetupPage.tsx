import { useState } from 'react';
import { useLocation } from 'wouter';
import { api, isDefinedError, safe } from '../api/client.ts';
import { CredentialsForm } from '../components/CredentialsForm.tsx';
import { usePageTitle } from '../lib/page-title.ts';
import { AuthLayout } from '../shell/AuthLayout.tsx';
import { useAuth } from './use-auth.ts';

export function SetupPage() {
  usePageTitle('Set up');
  const { refresh } = useAuth();
  const [, navigate] = useLocation();
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(creds: { username: string; password: string }) {
    setError(null);
    const [err] = await safe(api.auth.setup(creds));
    if (!err) {
      try {
        await refresh();
        navigate('/');
      } catch {
        setError('Account created, but loading your session failed. Reload the page.');
      }
    } else if (isDefinedError(err) && err.code === 'SETUP_ALREADY_DONE') {
      try {
        await refresh();
        navigate('/login');
      } catch {
        setError('Setup was already completed, but loading your session failed. Reload the page.');
      }
    } else {
      setError('Setup failed. Check the values and try again.');
    }
  }

  return (
    <AuthLayout>
      <CredentialsForm
        eyebrow="First run"
        title="Create the admin account"
        intro="The first account administers this server. Nothing else opens until it exists; you can invite others later from Settings → Users."
        submitLabel="Create account and sign in"
        minPasswordLength={12}
        error={error}
        onSubmit={onSubmit}
      />
    </AuthLayout>
  );
}

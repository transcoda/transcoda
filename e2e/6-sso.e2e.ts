import { type APIRequestContext, expect, type Page, request, test } from '@playwright/test';
import { CLIENT_ID, CLIENT_SECRET, ISSUER, SSO_SERVERS } from './fake-issuer.ts';
import { ADMIN } from './helpers.ts';

// Single sign-on through the fake provider on loopback (e2e/fake-issuer.mjs), against the two
// servers e2e/server.mjs starts for it: one signs out at the provider too, one only here. Their
// groups give kai the admin role, and the account is made at the first sign-in.

// A browser of its own for each test: no session from the main server, no provider session.
test.use({ storageState: { cookies: [], origins: [] } });

const urlOf = (port: number) => `http://localhost:${port}`;

/** Waits for the server, then creates its first admin, so the sign-in page shows. */
async function ready(api: APIRequestContext, base: string): Promise<void> {
  await expect
    .poll(
      async () => {
        try {
          return (await api.get(`${base}/api/v1/system/health`)).ok();
        } catch {
          return false;
        }
      },
      { timeout: 60_000 },
    )
    .toBe(true);
  const me = await (await api.get(`${base}/api/v1/auth/me`)).json();
  if (!me.setupRequired) return;
  const res = await api.post(`${base}/api/v1/auth/setup`, {
    data: ADMIN,
    headers: { origin: base },
  });
  expect(res.ok()).toBe(true);
}

test.beforeAll(async () => {
  const api = await request.newContext();
  for (const port of Object.values(SSO_SERVERS)) await ready(api, urlOf(port));
  await api.dispose();
});

/** From the sign-in page through the provider (signing in there if asked) into the app. */
async function signIn(page: Page, base: string, { atProvider }: { atProvider: boolean }) {
  await page.goto(`${base}/login`);
  await page.getByRole('link', { name: 'Sign in with Example SSO' }).click();
  const proceed = page.getByRole('link', { name: 'Continue as kai' });
  if (atProvider) {
    await expect(page).toHaveURL(new RegExp(`^${ISSUER}/authorize\\?`));
    await proceed.click();
  }
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  await expect(page).toHaveURL(`${base}/`);
}

/** The account page names kai and the link to the provider. */
async function seeAccount(page: Page, base: string) {
  await page.goto(`${base}/settings/account`);
  await expect(page.getByText('kai', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Linked to Example SSO')).toBeVisible();
}

test('signing in with single sign-on, then out at the provider too (TRANSCODA_OIDC_LOGOUT=idp)', async ({
  page,
}) => {
  const base = urlOf(SSO_SERVERS.idp);
  await signIn(page, base, { atProvider: true });
  await seeAccount(page, base);

  // The Users page shows the provider's settings read-only, never the secret.
  await page.goto(`${base}/settings/users`);
  await page.getByRole('button', { name: /Set on the server/ }).click();
  await expect(page.getByText('On: Sign in with Example SSO')).toBeVisible();
  await expect(page.getByText(ISSUER, { exact: true })).toBeVisible();
  await expect(page.getByText('Also signs out of Example SSO')).toBeVisible();
  await expect(page.getByText(CLIENT_SECRET)).toHaveCount(0);

  // Signing out passes through the provider's end-session endpoint and back to the sign-in page.
  const atLogout = page.waitForRequest((r) => r.url().startsWith(`${ISSUER}/logout?`));
  await page.getByRole('button', { name: 'Sign out' }).click();
  const logout = new URL((await atLogout).url());
  expect(logout.searchParams.get('client_id')).toBe(CLIENT_ID);
  expect(logout.searchParams.get('post_logout_redirect_uri')).toBe(`${base}/login`);
  await expect(page).toHaveURL(`${base}/login`);
  await expect(page.getByRole('link', { name: 'Sign in with Example SSO' })).toBeVisible();

  // The session here is gone, and so is the provider's: signing in asks at the provider again.
  await page.goto(`${base}/settings/account`);
  await expect(page).toHaveURL(`${base}/login`);
  await signIn(page, base, { atProvider: true });
});

test('signing out of single sign-on ends the session here only by default (TRANSCODA_OIDC_LOGOUT=local)', async ({
  page,
}) => {
  const base = urlOf(SSO_SERVERS.local);
  await signIn(page, base, { atProvider: true });
  await seeAccount(page, base);

  let toProvider = false;
  page.on('request', (r) => {
    if (r.url().startsWith(`${ISSUER}/logout`)) toProvider = true;
  });
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(`${base}/login`);
  expect(toProvider).toBe(false);
  await page.goto(`${base}/settings/account`);
  await expect(page).toHaveURL(`${base}/login`);

  // Still signed in at the provider: the button signs straight back in.
  await signIn(page, base, { atProvider: false });
  await seeAccount(page, base);
});

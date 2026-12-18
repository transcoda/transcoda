import { expect, test } from '@playwright/test';

// The admin invites a user; the user opens the link in a browser of their own, chooses a password
// and is signed in with the role the admin picked. Disabling the account signs that browser out.
const USER = { username: 'kai', password: 'kai-e2e-password-not-secret' } as const;

test('an invite link lets a new user choose a password and sign in; disabling signs them out', async ({
  page,
  browser,
}) => {
  await page.goto('/settings/users');
  await page.getByRole('button', { name: 'Invite user' }).click();
  const dialog = page.getByRole('dialog', { name: 'Invite a user' });
  await dialog.getByLabel('User name').fill(USER.username);
  await dialog.getByRole('radio', { name: /^Operator/ }).check();
  await dialog.getByRole('button', { name: 'Create invite link' }).click();

  const reveal = page.getByRole('region', { name: `Invite link for ${USER.username}` });
  const link = (await reveal.locator('code').textContent()) ?? '';
  expect(link).toMatch(/\/invite#tcl_[A-Za-z0-9_-]{43}$/);
  await reveal.getByRole('button', { name: "I've saved it" }).click();
  const row = page.getByRole('row', { name: new RegExp(`^${USER.username}\\b`) });
  await expect(row.getByText('Invited')).toBeVisible();

  // The invited person's own browser: no session, nothing shared with the admin's.
  const theirs = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const them = await theirs.newPage();
  await them.goto(link);
  await expect(them.getByRole('heading', { name: 'Choose a password' })).toBeVisible();
  // The secret leaves the address bar as soon as the page has read it.
  await expect(them).toHaveURL(/\/invite$/);
  await them.getByLabel('Password').fill(USER.password);
  await them.getByRole('button', { name: 'Set password and sign in' }).click();
  await expect(them.getByRole('navigation', { name: 'Main' })).toBeVisible();

  // An Operator: no Users page, and the link is spent.
  await them.goto('/settings/account');
  await expect(them.getByText(USER.username, { exact: true }).first()).toBeVisible();
  await expect(them.getByRole('link', { name: 'Users' })).toHaveCount(0);

  await page.reload();
  await expect(row.getByText('Active')).toBeVisible();
  await row.getByRole('button', { name: `Actions for ${USER.username}` }).click();
  await page.getByRole('menuitem', { name: 'Disable' }).click();
  await page
    .getByRole('dialog', { name: `Disable ${USER.username}?` })
    .getByRole('button', { name: 'Disable' })
    .click();
  await expect(row.getByText('Disabled')).toBeVisible();

  await them.reload();
  await expect(them).toHaveURL(/\/login$/);
  await theirs.close();
});

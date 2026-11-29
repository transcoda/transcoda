import { expect, test } from '@playwright/test';

// Runs after 1-workflow.e2e.ts: the Movies library is fed by the active Save space workflow.
test.describe.configure({ mode: 'serial' });

test('scanning the library runs its files, and the library shows each one', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/libraries');
  await page.getByRole('button', { name: 'Scan Movies now' }).click();

  // Real ffmpeg runs on the four fixtures; each finishes as replaced, kept original or nothing to do.
  await page.goto('/jobs');
  const table = page.getByRole('table');
  for (const title of ['Otter and Finch', 'Harbor Lights', 'The Paper Lantern', 'Quiet Meadow']) {
    await expect(table.getByRole('row', { name: new RegExp(title) })).toContainText(
      /Replaced|Kept original|Nothing to do/,
      { timeout: 90_000 },
    );
  }

  await page.getByRole('link', { name: 'Libraries' }).click();
  await page.getByRole('link', { name: 'Movies' }).click();
  await expect(page.getByRole('heading', { name: 'Movies', level: 1 })).toBeVisible();
  for (const title of ['Otter and Finch', 'Harbor Lights', 'The Paper Lantern', 'Quiet Meadow']) {
    await expect(page.getByRole('link', { name: new RegExp(title) })).toBeVisible();
  }

  await page.getByRole('radio', { name: 'Table' }).check();
  await expect(page.getByRole('row', { name: /Harbor Lights/ })).toBeVisible();

  await page.getByRole('searchbox', { name: 'Search this library' }).fill('lantern');
  await expect(page.getByRole('row', { name: /The Paper Lantern/ })).toBeVisible();
  await expect(page.getByRole('row', { name: /Harbor Lights/ })).toHaveCount(0);
});

test("a file's page shows its tracks and its jobs", async ({ page }) => {
  await page.goto('/libraries');
  await page.getByRole('link', { name: 'Movies' }).click();
  await page.getByRole('link', { name: /Harbor Lights/ }).click();
  await expect(page.getByRole('heading', { name: /Harbor Lights/, level: 1 })).toBeVisible();
  // The encode left HEVC video and both audio tracks.
  await expect(page.getByRole('definition').filter({ hasText: /^HEVC/ })).toBeVisible();
  await expect(page.getByRole('listitem').filter({ hasText: 'English · AAC' })).toBeVisible();
  await expect(page.getByRole('listitem').filter({ hasText: 'German · AAC' })).toBeVisible();
  const jobs = page.getByRole('table', { name: 'Jobs on this file' });
  await expect(jobs.getByRole('row', { name: /Harbor Lights/ })).toContainText('Replaced');
});

test("a job's page shows its result and the steps it took", async ({ page }) => {
  await page.goto('/jobs');
  await page
    .getByRole('table')
    .getByRole('link', { name: /Harbor Lights/ })
    .click();
  await expect(page.getByRole('heading', { name: /Harbor Lights/, level: 1 })).toBeVisible();
  for (const step of ['Library input', 'Encode video', 'Render', 'Size gate']) {
    await expect(page.getByText(step, { exact: true }).first()).toBeVisible();
  }
});

test("a job's trace steps through the path node by node", async ({ page }) => {
  await page.goto('/jobs');
  await page
    .getByRole('table')
    .getByRole('link', { name: /Harbor Lights/ })
    .click();
  const trace = page.getByRole('region', { name: 'Workflow trace' });
  const detail = trace.getByRole('complementary', { name: 'Selected node' });
  await trace.getByRole('button', { name: 'Next' }).click();
  await expect(detail.getByRole('heading', { level: 3 })).toContainText('Library input');
  await page.keyboard.press('ArrowRight');
  await expect(detail.getByRole('heading', { level: 3 })).toContainText('Already HEVC?');
  await expect(detail.getByText('Left by No')).toBeVisible();
  await expect(trace.getByText(/^Step 2 of \d+$/)).toBeVisible();
  // The steps list follows the stepper.
  await expect(page.getByRole('button', { name: /Already HEVC\?/, pressed: true })).toBeVisible();
});

test("a job's file opens in the editor pinned, and Dry run again plans that file", async ({
  page,
}) => {
  await page.goto('/jobs');
  await page
    .getByRole('table')
    .getByRole('link', { name: /Otter and Finch/ })
    .click();
  await expect(page.getByRole('heading', { name: /Otter and Finch/, level: 1 })).toBeVisible();
  const past = page.url();
  await page.getByRole('link', { name: 'Open in editor' }).click();

  const banner = page.getByRole('status').filter({ hasText: 'Dry runs use' });
  await expect(banner).toContainText(
    /Dry runs use Otter and Finch[^,]*, from its job\. It ran v2, the version you're editing\./,
  );
  await page.getByRole('button', { name: 'Dry run again' }).click();

  // The new dry run's job, on the same file.
  await expect(page).toHaveURL(/\/jobs\/[^/?]+$/);
  expect(page.url()).not.toBe(past);
  await expect(page.getByRole('heading', { name: /Otter and Finch/, level: 1 })).toBeVisible();
  await expect(page.getByText('Dry run', { exact: false }).first()).toBeVisible();
});

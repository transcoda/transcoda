import { expect, type Page, test } from '@playwright/test';
import { settle } from './helpers.ts';

// The website (apps/web/site.html, docs/dev/site.md), served from its build by e2e/site-server.mjs.
// Taken still (`?still`: the last file at 60 % through its encode): desktop in light and dark,
// the phone in both too. Baselines: `pnpm e2e:update`.

const SITE = `http://127.0.0.1:${Number(process.env.E2E_SITE_PORT ?? 4174)}`;

async function open(page: Page, colorScheme: 'light' | 'dark') {
  await page.emulateMedia({ colorScheme });
  await page.goto(`${SITE}/?still`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'Run ffmpeg on your whole library.',
  );
  // Render is running at 60 % (on a phone the cards are icon tiles, without the activity line).
  await expect(page.getByTestId('tc-node-render')).toHaveClass(/is-running/);
  await settle(page);
}

test('the website, still', async ({ page }) => {
  // The light and dark projects take their own scheme; the phone project takes both.
  const project = test.info().project.name;
  const schemes =
    project === 'phone' ? (['light', 'dark'] as const) : [project as 'light' | 'dark'];
  for (const scheme of schemes) {
    await open(page, scheme);
    await expect(page).toHaveScreenshot(`site-${scheme}.png`, { fullPage: true });
  }
});

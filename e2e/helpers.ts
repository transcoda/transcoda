import type { Page } from '@playwright/test';

/** The admin the setup spec creates; a throwaway server, so a fixed password is fine. */
export const ADMIN = { username: 'admin', password: 'e2e-password-not-secret' } as const;

/** Where e2e/server.mjs puts the fixture movies, as the server sees them. */
export const MOVIES_PATH = `${process.env.E2E_WORK ?? '/tmp/transcoda-e2e'}/media/movies`;

/**
 * Waits for a settled layout before a screenshot (docs/dev/testing.md): every font face loaded,
 * not only the ones already asked for (all `document.fonts.ready` waits on), every image in, and
 * the page's size and any canvas viewport unchanged for half a second. Under emulation a late font
 * or a late measurement otherwise lands after the shot. Not 'networkidle': the app's live event
 * stream stays open.
 */
export async function settle(page: Page): Promise<void> {
  await page.evaluate(() => Promise.allSettled([...document.fonts].map((face) => face.load())));
  await page.waitForFunction(() => [...document.images].every((img) => img.complete));
  await page.evaluate(() => {
    delete (window as unknown as { __settle?: unknown }).__settle;
  });
  await page.waitForFunction(
    () => {
      const root = document.documentElement;
      const viewports = [...document.querySelectorAll('.react-flow__viewport')].map(
        (el) => getComputedStyle(el).transform,
      );
      const sig = [root.scrollWidth, root.scrollHeight, ...viewports].join(' ');
      const w = window as unknown as { __settle?: { sig: string; same: number } };
      w.__settle = { sig, same: w.__settle?.sig === sig ? w.__settle.same + 1 : 0 };
      return w.__settle.same >= 5;
    },
    undefined,
    { polling: 100 },
  );
}

// The release highlights' screenshots (.changes/README.md, "Highlights"), one list per release:
// `pnpm screenshots --highlights [version]` takes a list's shots (the newest list without a
// version), each cropped to what its paragraph is about. Add the next release's list at the top.
// A shot that needs plugins names them: take.ts then installs them from the fixture catalog
// (plugin-catalog.ts) on a server that trusts it, after the README's shots.
import type { Locator, Page } from '@playwright/test';
import type { PluginInstall } from './plugin-catalog.ts';

/** What take.ts's showcase made: the ids the shots open. */
export interface ShowcaseIds {
  libraries: { movies: string; shows: string };
  workflows: {
    saveSpace: string;
    shows: string;
    approval: string;
    quality: string;
    subtitles: string;
  };
  realJobs: {
    replaced: string;
    nothingToDo: string;
    failed: string;
    dryRun: string;
    approval: string;
    qualityGate: string;
    subtitles: string;
  };
}

/** A part of the page, in page pixels. */
export interface Clip {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ShotContext {
  page: Page;
  ids: ShowcaseIds;
  /** Sets the browser's clock a little ahead of the server's: what it just did reads "just now". */
  atServerNow(): Promise<void>;
}

export interface Shot {
  /** The file name, without `.png`. */
  name: string;
  /** Plugins installed (from the fixture catalog) before the release's shots are taken. */
  plugins?: PluginInstall[];
  /** Opens the page and answers the part to keep. The viewport is 1440×900 again afterwards. */
  take(c: ShotContext): Promise<Clip>;
}

/**
 * A box around `from` and `to` (and as wide as `across`), from the top of `from` to the bottom of
 * `to`, padded.
 */
async function box(
  page: Page,
  from: Locator,
  to: Locator,
  pad = 24,
  across?: Locator,
  bottom = pad,
): Promise<Clip> {
  // Bounding boxes are in the viewport; at the top of the page that is the page.
  await page.evaluate(() => window.scrollTo(0, 0));
  const a = await from.boundingBox();
  const b = await to.boundingBox();
  const c = across ? await across.boundingBox() : b;
  if (!a || !b || !c) throw new Error('nothing to crop to');
  const width = page.viewportSize()?.width ?? 1440;
  const x = Math.max(0, Math.min(a.x, b.x, c.x) - pad);
  const y = Math.max(0, a.y - pad);
  return {
    x,
    y,
    width: Math.min(width, Math.max(a.x + a.width, b.x + b.width, c.x + c.width) + pad) - x,
    height: b.y + b.height + bottom - y,
  };
}

/** The Plugins page, its catalog loaded. */
async function pluginsPage(page: Page) {
  await page.goto('/plugins');
  await page.getByRole('heading', { name: 'Plugins', level: 1 }).waitFor();
  await page.locator('section[aria-labelledby="group-media-servers"]').waitFor();
}

/** Newest release first. */
export const HIGHLIGHTS: Record<string, Shot[]> = {
  '0.11.0': [
    {
      // Sonarr's settings: the URL with Auto-discover under it, and the API key.
      name: 'plugin-auto-discover',
      plugins: [{ name: 'sonarr', version: '1.3.0' }],
      async take({ page }) {
        await pluginsPage(page);
        const open = page.getByRole('button', { name: 'Sonarr settings' });
        await open.click();
        const panel = page.locator(`[id="${await open.getAttribute('aria-controls')}"]`);
        const discover = panel.getByRole('button', { name: 'Auto-discover Sonarr' });
        await discover.waitFor();
        // From the top of the settings card down to just under Auto-discover.
        const card = panel.locator('.plugin-settings').first();
        return box(page, card, discover, 16, card, 20);
      },
    },
    {
      // What's new in the update an installed plugin is offered.
      name: 'plugin-whats-new',
      plugins: [{ name: 'jellyfin', version: '1.0.0' }],
      async take({ page }) {
        await pluginsPage(page);
        await page.getByRole('button', { name: "1.1.0 available, what's new" }).click();
        const dialog = page.getByRole('dialog', { name: /What's new in Jellyfin/ });
        await dialog.waitFor();
        return box(page, dialog, dialog, 0);
      },
    },
    {
      // The Media servers group of the catalog.
      name: 'media-servers',
      async take({ page }) {
        await pluginsPage(page);
        const group = page.locator('section[aria-labelledby="group-media-servers"]');
        return box(page, group, group);
      },
    },
  ],
  '0.10.0': [
    {
      // The Quality gate: the job's steps, with the VMAF it measured.
      name: 'quality-gate',
      async take({ page, ids }) {
        await page.goto(`/jobs/${ids.realJobs.qualityGate}`);
        await page.getByRole('heading', { level: 1 }).waitFor();
        const steps = page.locator('section.job-steps');
        await steps.getByText(/scored VMAF/).waitFor();
        return box(page, steps, steps, 0);
      },
    },
    {
      // Subtitle files: the job's title and its result.
      name: 'subtitle-files',
      async take({ page, ids }) {
        await page.goto(`/jobs/${ids.realJobs.subtitles}`);
        await page.getByRole('heading', { level: 1 }).waitFor();
        const result = page.locator('section.job-result');
        await result.waitFor();
        return box(page, page.getByRole('navigation', { name: /breadcrumb/i }), result);
      },
    },
    {
      // Encode video's picture settings, in the editor's inspector (tall enough to show them all).
      name: 'encode-video-picture',
      async take({ page, ids }) {
        await page.setViewportSize({ width: 1440, height: 1500 });
        await page.goto(`/workflows/${ids.workflows.quality}`);
        await page
          .locator('[aria-roledescription="node"]', { hasText: 'Encode video' })
          .first()
          .click();
        const maxRes = page.getByText('Max resolution', { exact: true });
        await maxRes.waitFor();
        const cropHelp = page.getByText(/finds them in a few short samples/i);
        return box(page, maxRes, cropHelp, 16);
      },
    },
    {
      // Statistics: the totals and the likely saving.
      name: 'library-statistics',
      async take({ page, ids, atServerNow }) {
        await atServerNow();
        await page.goto(`/libraries/${ids.libraries.movies}/stats`);
        const savings = page.getByRole('region', { name: 'Likely savings' });
        await savings.getByRole('button', { name: /^Estimate/ }).click();
        const estimate = savings.getByText(/^if Save space/);
        await estimate.waitFor({ timeout: 60_000 });
        const title = page.getByRole('heading', { name: 'Statistics', level: 1 });
        return box(page, title, estimate, 24, savings, 10);
      },
    },
  ],
};

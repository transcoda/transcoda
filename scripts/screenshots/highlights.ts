// The release highlights' screenshots (.changes/README.md, "Highlights"), one list per release:
// `pnpm screenshots --highlights [version]` takes a list's shots (the newest list without a
// version), each cropped to what its paragraph is about. Add the next release's list at the top.
// A shot that needs plugins names them: take.ts then installs them from the fixture catalog
// (plugin-catalog.ts) on a server that trusts it, after the README's shots.
import { type APIRequestContext, type Locator, type Page, request } from '@playwright/test';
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

/** Calls the API as `ctx`'s session: the page's own (`page.request`), or another one. */
async function call<T>(ctx: APIRequestContext, origin: string, path: string, data: unknown) {
  const me = await ctx.get(`${origin}/api/v1/auth/me`);
  const body = me.ok() ? ((await me.json()) as { csrfToken?: unknown }) : {};
  const csrf = typeof body.csrfToken === 'string' ? body.csrfToken : '';
  const res = await ctx.post(`${origin}/api/v1${path}`, {
    headers: { 'x-csrf-token': csrf, origin },
    data,
  });
  if (!res.ok()) throw new Error(`POST ${path}: ${res.status()} ${await res.text()}`);
  return (await res.json()) as T;
}

/**
 * Invites `username` with `role` as the signed-in admin; with `accept`, the account then sets its
 * password from the link (in a session of its own, so the page stays signed in as the admin).
 */
async function invite(page: Page, username: string, role: string, accept: boolean) {
  const origin = new URL(page.url()).origin;
  const out = await call<{ link: { token: string } }>(page.request, origin, '/users', {
    username,
    role,
  });
  if (!accept) return;
  const own = await request.newContext();
  try {
    await call(own, origin, '/auth/link', {
      token: out.link.token,
      password: `${username}-showcase-password`,
    });
  } finally {
    await own.dispose();
  }
}

/**
 * A Script node's code, typed up to `facts.video[0].` so the editor suggests the stream's fields:
 * the code before the cursor, and after it.
 */
const SCRIPT_BEFORE = `// @output uhd 4K or HDR
// @output hd HD
// @output keep Already small
// @param keepUnderGb number Keep HEVC files under (GB)

function decide(facts, params) {
  const { codec, height } = facts.video[0];
  const gb = facts.file.sizeBytes / 1e9;
  console.log(\`\${codec} \${height}p, \${gb.toFixed(1)} GB\`);

  if (codec === 'hevc' && gb < (params.keepUnderGb ?? 6)) {
    return { output: 'keep', reason: \`already HEVC at \${gb.toFixed(1)} GB\` };
  }
  if (height > 1080 || facts.video[0].`;
const SCRIPT_AFTER = `
}
`;

/**
 * Adds a Script node to the workflow, opens its code in the full-size editor and types the code
 * above, the suggestions open at the cursor; answers the editor's dialog. The node is never saved,
 * so take this page's shot last before a new browser context.
 */
export async function scriptEditorInUse(page: Page, workflowId: string): Promise<Locator> {
  await page.goto(`/workflows/${workflowId}`);
  await page.locator('[aria-roledescription="node"]').first().waitFor();
  await page
    .getByRole('complementary', { name: 'Node palette' })
    .getByRole('button', { name: 'Script', exact: true })
    .click();
  await page
    .getByRole('complementary', { name: 'Inspector' })
    .getByRole('button', { name: 'Edit code' })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Script code' });
  await dialog.locator('.cm-lineNumbers').waitFor();
  await dialog.locator('.cm-content').click();
  // The end first, then the start: the cursor stays where the suggestions open.
  await page.keyboard.insertText(SCRIPT_AFTER);
  await page.keyboard.press('Control+Home');
  await page.keyboard.insertText(SCRIPT_BEFORE);
  await page.keyboard.type('h');
  await page.locator('.cm-tooltip-autocomplete').getByRole('option', { name: /hdr/ }).waitFor();
  return dialog;
}

/** Newest release first. */
export const HIGHLIGHTS: Record<string, Shot[]> = {
  '0.13.0': [
    {
      // Settings → Users: the admin, two people who took their invite and one still invited.
      name: 'users',
      async take({ page, atServerNow }) {
        await page.goto('/settings/users');
        await page.getByRole('button', { name: 'Invite user' }).waitFor();
        await invite(page, 'marta', 'editor', true);
        await invite(page, 'theo', 'operator', true);
        await invite(page, 'june', 'viewer', false);
        await atServerNow();
        await page.reload();
        const table = page.getByRole('region', { name: 'Accounts' });
        await table.getByText('june').waitFor();
        // The settings' own nav beside it names Users and Audit log.
        return box(page, page.getByRole('heading', { name: 'Settings', level: 1 }), table);
      },
    },
    {
      // The Script node's code in its full-size editor, the suggestions open over the code. Last:
      // the workflow is left with a node not saved.
      name: 'script-editor',
      async take({ page, ids }) {
        const dialog = await scriptEditorInUse(page, ids.workflows.quality);
        // The dialog's top and sides, down to just under the suggestions (the rest is empty).
        const list = page.locator('.cm-tooltip-autocomplete');
        return box(page, dialog, list, 0, dialog, 48);
      },
    },
  ],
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
        // The panel's top and sides, down to just under Auto-discover (its buttons are further down).
        return box(page, panel, discover, 12, panel, 12);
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

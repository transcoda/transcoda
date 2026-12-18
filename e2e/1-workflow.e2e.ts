import { expect, type Page, test } from '@playwright/test';
import { MOVIES_PATH } from './helpers.ts';

/** A node on the editor canvas by its title. */
const canvasNode = (page: Page, title: string) =>
  page
    .locator('[aria-roledescription="node"]')
    .filter({ has: page.getByText(title, { exact: true }) });

// Builds the workflow the other specs use: a library, the Save space example rewired to take its
// files from that library, saved and activated.
test('a library and a workflow built from an example, then activated', async ({ page }) => {
  await page.goto('/libraries');
  await page.getByRole('button', { name: 'New library' }).click();
  const dialog = page.getByRole('dialog', { name: 'New library' });
  await dialog.getByLabel('Name').fill('Movies');
  await dialog.getByLabel('Path').fill(MOVIES_PATH);
  await dialog.getByRole('button', { name: 'Create library' }).click();
  await expect(page.getByRole('link', { name: 'Movies' })).toBeVisible();

  await page.getByRole('link', { name: 'Workflows' }).click();
  // New workflow, then Cancel: back on the list, not on "Page not found" (#241).
  await page.getByRole('link', { name: 'New workflow' }).click();
  await expect(page.getByRole('heading', { name: 'New workflow', level: 1 })).toBeVisible();
  await page.getByRole('link', { name: 'Cancel' }).click();
  await expect(page.getByRole('heading', { name: 'Workflows', level: 1 })).toBeVisible();

  await page.getByRole('button', { name: /^Save space/ }).click();
  await expect(page.getByRole('heading', { name: 'Save space', level: 1 })).toBeVisible();

  // Swap the example's Manual input for a Library input on Movies.
  await canvasNode(page, 'Manual input').click();
  await page.keyboard.press('Delete');
  await expect(canvasNode(page, 'Manual input')).toHaveCount(0);
  await page
    .getByRole('complementary', { name: 'Node palette' })
    .getByRole('button', { name: 'Library input' })
    .click();
  const inspector = page.getByRole('complementary', { name: 'Inspector' });
  await inspector.getByRole('button', { name: /^Library/ }).click();
  await inspector.getByRole('option', { name: 'Movies' }).click();

  await canvasNode(page, 'Library input')
    .locator('.react-flow__handle[title="file out"]')
    .dragTo(canvasNode(page, 'Already HEVC?').locator('.react-flow__handle[title="file in"]'));
  await expect(
    page.getByRole('group', { name: 'Edge from Library input to Already HEVC?' }),
  ).toBeVisible();

  const issues = page.getByRole('region', { name: 'Issues' });
  await expect(issues.getByText(/error/i)).toHaveCount(0);

  await page.getByRole('button', { name: 'Save v2' }).click();
  await expect(page.getByRole('button', { name: /^v2 · Not active · saved/ })).toBeVisible();

  await page.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: /^Activate v2/ }).click();
  const confirm = page.getByRole('dialog');
  await confirm.getByRole('button', { name: /^Activate/ }).click();
  await expect(page.getByRole('button', { name: /^Active v2/ })).toBeVisible();

  await page.getByRole('link', { name: 'Libraries' }).click();
  const row = page.getByRole('row', { name: /Movies/ });
  await expect(row.getByRole('link', { name: 'Save space' })).toBeVisible();
  await expect(row.getByText('Active')).toBeVisible();
});

// At phone width the inspector is a bottom sheet that scrolls as one (#517): a selected node's
// header and settings keep their full height above the issues list, never squeezed under it.
test('on a phone the inspector sheet shows a node in full above the issues', async ({ page }) => {
  await page.setViewportSize({ width: 412, height: 915 });
  await page.goto('/');
  await page.getByRole('link', { name: 'Save space' }).click();
  await expect(page.getByText(/needs a wider window/)).toBeVisible();
  const sheet = page.getByRole('complementary', { name: 'Inspector' });

  // A card's title, and the node type the inspector's heading names.
  for (const [title, type] of [
    ['Already HEVC?', 'Video is'],
    ['Encode video', 'Encode video'],
  ] as const) {
    const close = page.getByRole('button', { name: 'Close inspector' });
    if (await close.isVisible()) await close.click();
    // The node may sit outside the small viewport, under the sheet: a click event selects it.
    await canvasNode(page, title).dispatchEvent('click');
    await expect(sheet.getByRole('heading', { name: type, level: 2 })).toBeVisible();

    const layout = await sheet.evaluate((col) => {
      const box = (selector: string) => {
        const el = col.querySelector<HTMLElement>(selector);
        if (!el) throw new Error(`no ${selector} in the inspector sheet`);
        const r = el.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, clipped: el.scrollHeight - el.clientHeight };
      };
      return {
        inspector: box('.inspector'),
        body: box('.inspector-body'),
        issues: box('.inspector-issues-region'),
      };
    });
    // Nothing of the inspector is squeezed out of its box...
    expect(layout.inspector.clipped).toBeLessThanOrEqual(1);
    expect(layout.body.clipped).toBeLessThanOrEqual(1);
    // ...and the issues list starts below it, not on top of it.
    expect(layout.inspector.bottom).toBeLessThanOrEqual(layout.issues.top + 1);
  }

  // Scrolled anywhere, no label is hidden behind the Close row (#522): what scrolls is clipped
  // below the row, never drawn under it. A label counts where its visible part (inside every
  // scroller around it) reaches up into the row.
  const covered = await sheet.evaluate(async (col) => {
    const head = col.querySelector('.sheet-head');
    const scroller = col.querySelector('.sheet-scroll') ?? col;
    if (!head) throw new Error('no Close row in the inspector sheet');
    const found: string[] = [];
    for (let y = 0; y <= scroller.scrollHeight - scroller.clientHeight; y += 23) {
      scroller.scrollTop = y;
      await new Promise(requestAnimationFrame);
      const headBottom = head.getBoundingClientRect().bottom;
      for (const label of col.querySelectorAll('label, .tc-field-label')) {
        const r = label.getBoundingClientRect();
        let top = r.top;
        let bottom = r.bottom;
        for (let el = label.parentElement; el && el !== col.parentElement; el = el.parentElement) {
          if (getComputedStyle(el).overflowY === 'visible') continue;
          const clip = el.getBoundingClientRect();
          top = Math.max(top, clip.top);
          bottom = Math.min(bottom, clip.bottom);
        }
        if (bottom > top && top < headBottom - 1) found.push(`${label.textContent} at ${y}`);
      }
    }
    return found;
  });
  expect(covered).toEqual([]);
});

// The Script code overlay's completion list stays inside the window with a margin, and no
// suggestion is cut short. The draft is never saved.
test('the Script code completion list stays inside a 1440 px window', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByRole('link', { name: 'Save space' }).click();
  await page
    .getByRole('complementary', { name: 'Node palette' })
    .getByRole('button', { name: 'Script', exact: true })
    .click();
  await page
    .getByRole('complementary', { name: 'Inspector' })
    .getByRole('button', { name: 'Edit code' })
    .click();
  const code = page.getByRole('dialog', { name: 'Script code' }).locator('.cm-content');
  await code.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Delete');
  await page.keyboard.type('if (facts.audio[0].pi');
  const list = page.locator('.cm-tooltip-autocomplete');
  await expect(list.getByRole('option', { name: /pixelFormat/ })).toBeVisible();

  const placed = await list.evaluate((el) => ({
    left: el.getBoundingClientRect().left,
    right: el.getBoundingClientRect().right,
    window: document.documentElement.clientWidth,
    cut: [...el.querySelectorAll('li')].filter((li) => li.scrollWidth > li.clientWidth).length,
  }));
  expect(placed.left).toBeGreaterThanOrEqual(8);
  expect(placed.right).toBeLessThanOrEqual(placed.window - 8);
  expect(placed.cut).toBe(0);
});

/** The code editor's chunk: built as its own file, named after its module. */
const EDITOR_CHUNK = /\/assets\/ScriptCodeEditor-[^/]*\.js$/;

// A Script node's code is written in a window-sized overlay (#524): the editor's chunk loads only
// when the overlay opens, an applied edit is in the node and in the saved workflow, and closing
// with an edit not applied asks first. The workflow is deleted again, so later specs never see it.
test('the Script code overlay edits the code, applies it and the workflow saves it', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const chunks: string[] = [];
  page.on('response', (r) => {
    if (EDITOR_CHUNK.test(r.url()) && r.ok()) chunks.push(r.url());
  });
  await page.goto('/workflows/new?kind=workflow');
  await page.getByLabel('Name').fill('Script check');
  await page.getByRole('button', { name: 'Create and open' }).click();
  await page
    .getByRole('complementary', { name: 'Node palette' })
    .getByRole('button', { name: 'Script', exact: true })
    .click();
  const inspector = page.getByRole('complementary', { name: 'Inspector' });
  await inspector.getByRole('button', { name: 'Start from the example' }).click();
  await expect(inspector.locator('.script-preview')).toContainText('@output large Large');
  expect(chunks).toEqual([]);

  const edit = inspector.getByRole('button', { name: 'Edit code' });
  await edit.click();
  const overlay = page.getByRole('dialog', { name: 'Script code' });
  // CodeMirror, not the plain field it falls back to: the chunk loads in the built app.
  await expect(overlay.locator('.cm-lineNumbers')).toBeVisible();
  await expect(overlay.getByRole('textbox', { name: 'Code' })).toBeFocused();
  expect(chunks).toHaveLength(1);
  await expect(
    overlay.getByRole('complementary', { name: 'Outputs, params and facts' }),
  ).toContainText('Large');

  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.insertText('// checked in the overlay');
  await expect(overlay.getByRole('status')).toHaveText('Not applied yet');
  await page.keyboard.press('ControlOrMeta+s');
  await expect(overlay.getByRole('status')).toHaveText('Applied to the node');
  await overlay.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(overlay).toBeHidden();
  await expect(edit).toBeFocused();

  await expect(page.getByRole('button', { name: /· unsaved changes/ })).toBeVisible();
  await page.getByRole('button', { name: /^Save v\d/ }).click();
  await expect(page.getByRole('button', { name: /^v\d · Not active · saved/ })).toBeVisible();
  await page.reload();
  await canvasNode(page, 'Script').click();
  await inspector.getByRole('button', { name: 'Edit code' }).click();
  await expect(overlay.locator('.cm-content')).toContainText('// checked in the overlay');

  // An edit not applied: Escape asks, and Discard leaves the node as it was. Escape first closes
  // the suggestions CodeMirror may still be fetching for what was just typed, so it is pressed
  // until the question shows.
  await page.keyboard.insertText('// thrown away');
  const ask = page.getByRole('dialog', { name: 'Discard your changes?' });
  await expect(async () => {
    await page.keyboard.press('Escape');
    await expect(ask).toBeVisible({ timeout: 500 });
  }).toPass();
  await ask.getByRole('button', { name: 'Discard changes' }).click();
  await expect(overlay).toBeHidden();
  await expect(page.getByRole('button', { name: /^v\d · Not active · saved/ })).toBeVisible();

  await page.goto('/');
  await page.getByRole('button', { name: 'Actions for Script check' }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await page
    .getByRole('dialog', { name: 'Delete Script check?' })
    .getByRole('button', { name: 'Delete' })
    .click();
  await expect(page.getByRole('link', { name: 'Script check' })).toHaveCount(0);
});

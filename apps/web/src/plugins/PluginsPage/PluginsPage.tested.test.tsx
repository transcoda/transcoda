import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  plugins: {
    list: vi.fn(),
    catalog: vi.fn(),
    get: vi.fn(),
    install: vi.fn(),
    update: vi.fn(),
    updateCheck: vi.fn(),
    remove: vi.fn(),
    enable: vi.fn(),
    disable: vi.fn(),
    restart: vi.fn(),
    catalogsAdd: vi.fn(),
    catalogsRemove: vi.fn(),
    settingsGet: vi.fn(),
    settingsSave: vi.fn(),
    settingsTest: vi.fn(),
  },
  nodes: { list: vi.fn() },
  events: { subscribe: vi.fn() },
}));
vi.mock('../../api/client.ts', async () => {
  const orpc = await import('@orpc/client');
  return { api: mocks, isDefinedError: orpc.isDefinedError, safe: orpc.safe };
});

import { catalogOutput, plugin } from '../../testing/fixtures/plugins.ts';
import { TESTED_WITH_TIP } from './tested-text.ts';
import { listOf, open, openSettings, row, setupPluginsPageMocks, view } from './testing.tsx';

setupPluginsPageMocks(mocks);
afterEach(cleanup);

// Invented builds of a service called Example.
const TESTED = { example: ['2.4.1.100', '2.5.0.12'] };

/** The catalog fixture with the first version's tested builds set. */
function catalogTested(testedWith: typeof TESTED | null) {
  const out = catalogOutput();
  const v = out.catalogs[0]?.plugins[0]?.versions[0];
  if (!v) throw new Error('fixture has no version');
  v.testedWith = testedWith;
  return out;
}

describe('PluginsPage: tested with', () => {
  it('an installed row says which lines it was tested with, and its settings list the builds', async () => {
    mocks.plugins.list.mockResolvedValue(listOf([plugin({ testedWith: TESTED })]));
    await open();
    expect(within(row()).getByText('Tested with Example 2.4 and 2.5')).toBeTruthy();
    const r = openSettings();
    const section = within(r).getByRole('region', { name: /^Tested with/ });
    expect(within(section).getByText('Example 2.4 and 2.5')).toBeTruthy();
    expect(within(section).getByText('2.4.1.100, 2.5.0.12')).toBeTruthy();
    const tip = within(section).getByRole('button', { name: 'What does tested with mean?' });
    expect(document.getElementById(tip.getAttribute('aria-describedby') ?? '')?.textContent).toBe(
      TESTED_WITH_TIP,
    );
  });

  it('a plugin without tested builds says nothing about them', async () => {
    await open();
    expect(within(row()).queryByText(/Tested with/)).toBeNull();
    const r = openSettings();
    expect(within(r).queryByRole('region', { name: /^Tested with/ })).toBeNull();
  });

  it('a catalog card and the install dialog show the tested lines and the exact builds', async () => {
    mocks.plugins.list.mockResolvedValue(listOf([]));
    mocks.plugins.catalog.mockResolvedValue(catalogTested(TESTED));
    view();
    const install = await screen.findByRole('button', { name: 'Install Example 1.0.0' });
    const card = install.closest('article') as HTMLElement;
    expect(within(card).getByText('Tested with Example 2.4 and 2.5')).toBeTruthy();
    fireEvent.click(install);
    const dialog = await screen.findByRole('dialog', { name: 'Install Example 1.0.0?' });
    const dt = within(dialog).getByText('Tested with', { selector: 'dt' });
    const dd = dt.parentElement?.querySelector('dd') as HTMLElement;
    expect(within(dd).getByText('Example 2.4 and 2.5')).toBeTruthy();
    expect(within(dd).getByText('2.4.1.100, 2.5.0.12')).toBeTruthy();
  });

  it('a catalog version without tested builds shows neither line', async () => {
    mocks.plugins.list.mockResolvedValue(listOf([]));
    mocks.plugins.catalog.mockResolvedValue(catalogTested(null));
    view();
    const install = await screen.findByRole('button', { name: 'Install Example 1.0.0' });
    expect(within(install.closest('article') as HTMLElement).queryByText(/Tested with/)).toBeNull();
    fireEvent.click(install);
    const dialog = await screen.findByRole('dialog', { name: 'Install Example 1.0.0?' });
    expect(within(dialog).queryByText('Tested with', { selector: 'dt' })).toBeNull();
  });
});

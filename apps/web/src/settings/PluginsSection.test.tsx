import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { settingsFixture } from './testing.ts';

const mocks = vi.hoisted(() => ({ get: vi.fn(), update: vi.fn() }));
vi.mock('../api/client.ts', () => ({
  api: { settings: { get: mocks.get, update: mocks.update } },
}));

import { renderAt } from '../testing/render.tsx';
import { PluginsSection } from './PluginsSection.tsx';

beforeEach(() => {
  mocks.get.mockReset().mockResolvedValue(settingsFixture());
  mocks.update.mockReset();
});
afterEach(cleanup);

const timeout = () => screen.getByRole('spinbutton', { name: /call timeout/i }) as HTMLInputElement;

describe('PluginsSection', () => {
  it('the call timeout is edited in seconds and sent in milliseconds', async () => {
    const answer = settingsFixture();
    answer.plugins.callTimeoutMs = { value: 5000, default: 30_000, source: { kind: 'database' } };
    mocks.update.mockResolvedValue(answer);
    renderAt('/settings/plugins', <PluginsSection />);
    await screen.findByRole('spinbutton', { name: /call timeout/i });
    expect(timeout().value).toBe('30');
    expect(screen.getByText('Applies to the next plugin call')).toBeTruthy();
    fireEvent.change(timeout(), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith({ pluginCallTimeoutMs: 5000 }));
    await waitFor(() => expect(timeout().value).toBe('5'));
  });

  it('a timeout outside 1–3600 seconds is refused by the field', async () => {
    renderAt('/settings/plugins', <PluginsSection />);
    await screen.findByRole('spinbutton', { name: /call timeout/i });
    fireEvent.change(timeout(), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Enter a whole number from 1 to 3600')).toBeTruthy();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('finish-step timeout and isolation are read-only; catalogs link to the Plugins page', async () => {
    renderAt('/settings/plugins', <PluginsSection />);
    // The shared "Set on the server" panel starts closed.
    fireEvent.click(await screen.findByRole('button', { name: /Set on the server/ }));
    expect(screen.getByText('600 seconds')).toBeTruthy();
    // Not editable on this page, and it says so.
    expect(
      screen.getByText(
        "How long a plugin's finish step may run before it is stopped. Not editable here.",
      ),
    ).toBeTruthy();
    expect(screen.getByText('Separate user')).toBeTruthy();
    expect(screen.queryByRole('spinbutton', { name: /finish/i })).toBeNull();
    const link = screen.getByRole('link', { name: /catalogs are managed on the plugins page/i });
    expect(link.getAttribute('href')).toBe('/plugins');
  });

  it('a finish-step timeout stored in the database says where it comes from', async () => {
    const loaded = settingsFixture();
    loaded.plugins.finishRunTimeoutMs = { value: 120_000, source: { kind: 'database' } };
    mocks.get.mockResolvedValue(loaded);
    renderAt('/settings/plugins', <PluginsSection />);
    fireEvent.click(await screen.findByRole('button', { name: /Set on the server/ }));
    const row = screen.getByText('120 seconds').closest('.setting-row') as HTMLElement;
    expect(row.querySelector('.setting-tag')?.textContent).toBe('Set here');
  });

  it('isolation turned off names its variable', async () => {
    const loaded = settingsFixture();
    loaded.plugins.isolation = { mode: 'same-user', variable: 'TRANSCODA_PLUGIN_ISOLATION' };
    mocks.get.mockResolvedValue(loaded);
    const { container } = renderAt('/settings/plugins', <PluginsSection />);
    fireEvent.click(await screen.findByRole('button', { name: /Set on the server/ }));
    expect(screen.getByText('Same user')).toBeTruthy();
    expect(container.textContent).toContain('From TRANSCODA_PLUGIN_ISOLATION');
  });

  it('developer mode is off by default and cannot be turned on without a development folder', async () => {
    renderAt('/settings/plugins', <PluginsSection />);
    const box = (await screen.findByRole('checkbox', {
      name: /developer mode/i,
    })) as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(box.disabled).toBe(true);
    expect(screen.getByText(/Set TRANSCODA_PLUGIN_DEV_DIR/)).toBeTruthy();
  });

  it('with a development folder, developer mode is switched on and sent on its own', async () => {
    const loaded = settingsFixture();
    loaded.plugins.devDir = {
      value: '/srv/plugin-bundles',
      variable: 'TRANSCODA_PLUGIN_DEV_DIR',
      set: true,
    };
    mocks.get.mockResolvedValue(loaded);
    const answer = structuredClone(loaded);
    answer.plugins.devMode = { value: true, default: false, source: { kind: 'database' } };
    mocks.update.mockResolvedValue(answer);
    renderAt('/settings/plugins', <PluginsSection />);
    const box = (await screen.findByRole('checkbox', {
      name: /developer mode/i,
    })) as HTMLInputElement;
    expect(box.disabled).toBe(false);
    expect(screen.getByText(/Bundles in \/srv\/plugin-bundles load unsigned/)).toBeTruthy();
    fireEvent.click(box);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith({ pluginDevMode: true }));
  });
});

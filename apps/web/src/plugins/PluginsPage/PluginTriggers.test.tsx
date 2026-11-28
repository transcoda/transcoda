import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { PluginDetail } from '@transcoda/contract';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ plugins: { get: vi.fn() } }));
vi.mock('../../api/client.ts', () => ({ api: mocks }));

import { pluginDetail } from '../../testing/fixtures/plugins.ts';
import { renderAt } from '../../testing/render.tsx';
import { PluginTriggers } from './PluginTriggers.tsx';

afterEach(cleanup);

type Trigger = PluginDetail['triggers'][number];

const trigger = (over: Partial<Trigger> = {}): Trigger => ({
  id: 'import',
  title: 'Import',
  description: 'Queues the files Sonarr imports.',
  icon: 'download',
  path: '/api/triggers/sonarr/import',
  url: 'https://transcoda.example.net/api/triggers/sonarr/import',
  auth: { kind: 'basic' },
  ...over,
});

function show(triggers: Trigger[]) {
  mocks.plugins.get.mockResolvedValue(pluginDetail({ name: 'sonarr', triggers }));
  return renderAt('/plugins', <PluginTriggers name="sonarr" />);
}

const section = () => screen.findByRole('region', { name: 'Triggers' });

describe('PluginTriggers', () => {
  it('shows the URL from TRANSCODA_PUBLIC_URL, the auth, the token scope and the host check', async () => {
    const v = show([trigger()]);
    const s = await section();
    expect(mocks.plugins.get).toHaveBeenCalledWith({ name: 'sonarr' });
    expect(within(s).getByText('Import')).toBeTruthy();
    expect(within(s).getByText('Queues the files Sonarr imports.')).toBeTruthy();
    expect(
      within(s).getByText('https://transcoda.example.net/api/triggers/sonarr/import'),
    ).toBeTruthy();
    expect(within(s).queryByText(/Built from the address of this page/)).toBeNull();
    expect(
      within(s).getByText('Basic auth: any user name, the API token as the password'),
    ).toBeTruthy();
    expect(within(s).getByText('jobs:create')).toBeTruthy();
    expect(within(s).getByText('TRANSCODA_ALLOWED_HOSTS')).toBeTruthy();
    fireEvent.click(within(s).getByRole('link', { name: 'Settings → API tokens' }));
    expect(v.location()).toBe('/settings/api-tokens');
  });

  it('without TRANSCODA_PUBLIC_URL, builds the URL from this page and says so', async () => {
    show([trigger({ url: null })]);
    const s = await section();
    expect(
      within(s).getByText(`${window.location.origin}/api/triggers/sonarr/import`),
    ).toBeTruthy();
    expect(within(s).getByText(/Built from the address of this page/)).toBeTruthy();
  });

  it('names the header of a header trigger', async () => {
    show([trigger({ auth: { kind: 'header', header: 'X-Api-Key' } })]);
    const s = await section();
    expect(within(s).getByText('The API token in the X-Api-Key header')).toBeTruthy();
  });

  it('warns about a trigger whose auth this Transcoda does not know', async () => {
    show([trigger({ auth: null })]);
    const s = await section();
    expect(within(s).getByRole('alert').textContent).toContain('never runs');
    expect(within(s).queryByText('jobs:create')).toBeNull();
  });

  it('copies the URL', async () => {
    const writeText = vi.fn(async () => {});
    const real = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    try {
      show([trigger()]);
      const s = await section();
      fireEvent.click(within(s).getByRole('button', { name: 'Copy URL of Import' }));
      await waitFor(() =>
        expect(writeText).toHaveBeenCalledWith(
          'https://transcoda.example.net/api/triggers/sonarr/import',
        ),
      );
      expect(await screen.findByText('Copied')).toBeTruthy();
    } finally {
      if (real) Object.defineProperty(navigator, 'clipboard', real);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('shows nothing for a plugin without triggers, or when the detail cannot be read', async () => {
    const { container } = show([]);
    await waitFor(() => expect(mocks.plugins.get).toHaveBeenCalled());
    expect(container.querySelector('.plugin-triggers')).toBeNull();
    cleanup();
    mocks.plugins.get.mockRejectedValue(new Error('timeout'));
    const failed = renderAt('/plugins', <PluginTriggers name="sonarr" />);
    await waitFor(() => expect(mocks.plugins.get).toHaveBeenCalledTimes(2));
    expect(failed.container.querySelector('.plugin-triggers')).toBeNull();
  });
});

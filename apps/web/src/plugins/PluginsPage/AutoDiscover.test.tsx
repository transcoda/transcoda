import { ORPCError } from '@orpc/client';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import type { PluginDiscoverOutput } from '@transcoda/contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  plugins: {
    get: vi.fn(),
    settingsGet: vi.fn(),
    settingsSave: vi.fn(),
    settingsTest: vi.fn(),
    testMapping: vi.fn(),
    discover: vi.fn(),
  },
  libraries: { list: vi.fn(), create: vi.fn() },
}));
vi.mock('../../api/client.ts', async () => {
  const orpc = await import('@orpc/client');
  return { api: mocks, isDefinedError: orpc.isDefinedError, safe: orpc.safe };
});

import { serviceDetail } from '../../testing/fixtures/plugins.ts';
import { renderAt } from '../../testing/render.tsx';
import { IntegrationSettings } from './IntegrationSettings.tsx';

const looked: PluginDiscoverOutput['looked'] = {
  names: ['service'],
  gateway: '172.18.0.1',
  broadcast: false,
  networks: [],
  ports: [8989],
  bridge: true,
};
const found = (over: Partial<PluginDiscoverOutput['found'][number]> = {}) => ({
  url: 'http://service:8989',
  product: 'Service',
  name: 'Upstairs',
  version: null,
  via: 'name' as const,
  ...over,
});
const answer = (
  list: PluginDiscoverOutput['found'],
  over: Partial<PluginDiscoverOutput> = {},
): PluginDiscoverOutput => ({ found: list, looked, stoppedEarly: false, ...over });

const settings = (over: Record<string, unknown> = {}) => ({
  settings: { pathMappings: [], insecureTls: false, ...over },
  lastTest: null,
  needsReview: null,
});

beforeEach(() => {
  mocks.plugins.get.mockReset().mockResolvedValue(
    serviceDetail({
      integration: {
        ...(serviceDetail().integration as NonNullable<
          ReturnType<typeof serviceDetail>['integration']
        >),
        discovery: { setting: 'url' },
      },
    }),
  );
  mocks.plugins.settingsGet.mockReset().mockResolvedValue(settings());
  mocks.plugins.settingsSave.mockReset();
  mocks.plugins.settingsTest.mockReset();
  mocks.plugins.discover.mockReset();
});
afterEach(cleanup);

async function open() {
  renderAt('/plugins', <IntegrationSettings name="service" />);
  await screen.findByLabelText('Server URL');
}
const url = () => screen.getByLabelText('Server URL') as HTMLInputElement;
const discoverButton = () => screen.getByRole('button', { name: 'Auto-discover Service' });
const saveButton = () => screen.getByRole('button', { name: 'Save and test' }) as HTMLButtonElement;

describe('Auto-discover', () => {
  it('shows only when the plugin describes how to find its service', async () => {
    mocks.plugins.get.mockResolvedValue(serviceDetail());
    await open();
    expect(screen.queryByRole('button', { name: /Auto-discover/ })).toBeNull();
  });

  it('one find with the field empty fills it, says so and moves focus to the key; nothing is saved', async () => {
    mocks.plugins.discover.mockResolvedValue(answer([found()]));
    await open();
    fireEvent.click(discoverButton());
    expect(
      await screen.findByText(/Found Service “Upstairs” at http:\/\/service:8989/),
    ).toBeTruthy();
    expect(screen.getByText(/Enter its API key, then Save and test/)).toBeTruthy();
    expect(mocks.plugins.discover).toHaveBeenCalledWith(
      { name: 'service', network: false },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(url().value).toBe('http://service:8989');
    expect(document.activeElement).toBe(screen.getByLabelText('API key'));
    expect(saveButton().disabled).toBe(false);
    expect(mocks.plugins.settingsSave).not.toHaveBeenCalled();
  });

  it('several finds are a list; the picked one goes in the field', async () => {
    mocks.plugins.discover.mockResolvedValue(
      answer([found(), found({ url: 'http://172.18.0.1:8989', name: 'Basement', via: 'gateway' })]),
    );
    await open();
    fireEvent.click(discoverButton());
    expect(await screen.findByRole('group', { name: 'Found 2' })).toBeTruthy();
    expect(screen.getByText('Docker name')).toBeTruthy();
    expect(screen.getByText('Docker host')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: /172\.18\.0\.1/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Use this address/ }));
    expect(url().value).toBe('http://172.18.0.1:8989');
    expect(mocks.plugins.settingsSave).not.toHaveBeenCalled();
  });

  it('never overwrites an address already typed without the list', async () => {
    mocks.plugins.settingsGet.mockResolvedValue(
      settings({ url: 'http://typed:1234', apiKey: { set: true } }),
    );
    mocks.plugins.discover.mockResolvedValue(answer([found()]));
    await open();
    fireEvent.click(discoverButton());
    expect(await screen.findByRole('group', { name: 'Found 1' })).toBeTruthy();
    expect(url().value).toBe('http://typed:1234');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(url().value).toBe('http://typed:1234');
    expect(screen.queryByRole('group')).toBeNull();
  });

  it('nothing found says where it looked and why, and offers the local network as a second step', async () => {
    mocks.plugins.discover
      .mockResolvedValueOnce(answer([]))
      .mockResolvedValueOnce(
        answer([], { looked: { ...looked, networks: ['172.18.0.0/24'] }, stoppedEarly: true }),
      );
    await open();
    fireEvent.click(discoverButton());
    expect(
      await screen.findByText(
        /No Service found\. Looked at the name service and the Docker host 172\.18\.0\.1, on port 8989\./,
      ),
    ).toBeTruthy();
    expect(screen.getByText(/runs in a Docker bridge network/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Search the local network too' }));
    expect(mocks.plugins.discover).toHaveBeenLastCalledWith(
      { name: 'service', network: true },
      expect.anything(),
    );
    expect(await screen.findByText(/the addresses on 172\.18\.0\.0\/24/)).toBeTruthy();
    expect(screen.getByText(/stopped after 10 seconds/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Search the local network too' })).toBeNull();
  });

  it('shows the search while it runs, and Cancel stops it', async () => {
    let signal: AbortSignal | undefined;
    mocks.plugins.discover.mockImplementation(
      (_input: unknown, opts: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          signal = opts.signal;
          opts.signal.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    await open();
    fireEvent.click(discoverButton());
    expect(screen.getByText('Looking for Service…')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(signal?.aborted).toBe(true);
    await waitFor(() => expect(discoverButton()).toBeTruthy());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a search refused because another one runs says so', async () => {
    mocks.plugins.discover.mockRejectedValue(
      new ORPCError('RATE_LIMITED', {
        status: 429,
        message: 'A search is already running',
        data: { retryAfterSeconds: 10 },
        defined: true,
      }),
    );
    await open();
    fireEvent.click(discoverButton());
    expect((await screen.findByRole('alert')).textContent).toBe(
      'A search is already running; try again in a moment.',
    );
  });
});

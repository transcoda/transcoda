import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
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

// "Tested with" (#498): where the page learns the server's version (a connection test, a find),
// a version outside the tested lines gets a quiet note. It never blocks a step or a button.
const TESTED = { service: ['4.0.20.3014', '5.0.0.3041'] };
const NOTE = "Your Service 3.0 isn't in the tested versions (4.0 and 5.0). Steps still run.";

const stored = (lastVersion: string | null) => ({
  settings: {
    url: 'https://svc.test',
    apiKey: { set: true },
    pathMappings: [],
    insecureTls: false,
  },
  lastTest:
    lastVersion === null
      ? null
      : {
          at: new Date().toISOString(),
          result: { ok: true, message: 'Connected', version: lastVersion },
        },
  needsReview: null,
});

function detail(testedWith: typeof TESTED | null = TESTED) {
  const base = serviceDetail({ testedWith });
  const integration = base.integration as NonNullable<typeof base.integration>;
  return { ...base, integration: { ...integration, discovery: { setting: 'url' } } };
}

beforeEach(() => {
  mocks.plugins.get.mockReset().mockResolvedValue(detail());
  mocks.plugins.settingsGet.mockReset().mockResolvedValue(stored(null));
  mocks.plugins.settingsSave.mockReset();
  mocks.plugins.settingsTest.mockReset();
  mocks.plugins.discover.mockReset();
});
afterEach(cleanup);

async function open() {
  renderAt('/plugins', <IntegrationSettings name="service" />);
  await screen.findByLabelText('Server URL');
}

describe('IntegrationSettings: tested versions', () => {
  it('notes a last test on a version outside the tested lines', async () => {
    mocks.plugins.settingsGet.mockResolvedValue(stored('3.0.10.1567'));
    await open();
    expect(screen.getByRole('note').textContent).toBe(NOTE);
    // Information only: testing stays possible.
    expect(
      (screen.getByRole('button', { name: 'Test connection for service' }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });

  it('says nothing for another patch of a tested line', async () => {
    mocks.plugins.settingsGet.mockResolvedValue(stored('4.0.15.2941'));
    await open();
    expect(screen.queryByText(/isn't in the tested versions/)).toBeNull();
  });

  it('says nothing when the plugin lists no tested versions', async () => {
    mocks.plugins.get.mockResolvedValue(detail(null));
    mocks.plugins.settingsGet.mockResolvedValue(stored('3.0.10.1567'));
    await open();
    expect(screen.queryByText(/isn't in the tested versions/)).toBeNull();
  });

  it('a connection test just run decides, over the stored one', async () => {
    mocks.plugins.settingsGet.mockResolvedValue(stored('4.0.20.3014'));
    mocks.plugins.settingsTest.mockResolvedValue({
      ok: true,
      message: 'Connected',
      version: '3.0.10.1567',
    });
    await open();
    expect(screen.queryByText(/isn't in the tested versions/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Test connection for service' }));
    expect(await screen.findByText(NOTE)).toBeTruthy();
  });

  it('a find put in the URL field is compared too, until another URL is typed', async () => {
    mocks.plugins.settingsGet.mockResolvedValue({ ...stored(null), settings: {} });
    mocks.plugins.discover.mockResolvedValue({
      found: [
        {
          url: 'http://service:8989',
          product: 'Service',
          name: null,
          version: '3.0.10.1567',
          via: 'name',
        },
      ],
      looked: {
        names: ['service'],
        gateway: null,
        broadcast: false,
        networks: [],
        ports: [8989],
        bridge: false,
      },
      stoppedEarly: false,
    });
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Auto-discover Service' }));
    expect(await screen.findByText(NOTE)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Server URL'), {
      target: { value: 'http://other:8989' },
    });
    await waitFor(() => expect(screen.queryByText(NOTE)).toBeNull());
  });
});

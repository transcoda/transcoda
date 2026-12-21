import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { Worker } from '@transcoda/contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  workers: { list: vi.fn(), add: vi.fn(), setEnabled: vi.fn(), remove: vi.fn() },
}));
vi.mock('../../api/client.ts', async () => {
  const orpc = await import('@orpc/client');
  return { api: mocks, isDefinedError: orpc.isDefinedError, safe: orpc.safe };
});

import { ORPCError } from '@orpc/client';
import { renderAt } from '../../testing/render.tsx';
import { WorkersSection } from './WorkersSection.tsx';
import { slotsText } from './WorkersTable.tsx';

function worker(over: Partial<Worker> = {}): Worker {
  return {
    id: 'k1',
    name: 'Attic',
    state: 'online',
    appVersion: '0.14.0',
    ffmpegVersion: '8.1',
    gpus: ['GPU 0 · Test GPU'],
    encodeSlots: 2,
    maxSlots: null,
    cpuEncodes: true,
    lastSeenAt: new Date(Date.now() - 5_000).toISOString(),
    createdAt: '2026-12-01T09:00:00.000Z',
    currentJobs: 1,
    ...over,
  };
}

const show = () => renderAt('/settings/workers', <WorkersSection />);

function pick(name: string, item: string) {
  fireEvent.click(screen.getByRole('button', { name: `Actions for ${name}` }));
  fireEvent.click(screen.getByRole('menuitem', { name: item }));
}

beforeEach(() => {
  for (const fn of Object.values(mocks.workers)) fn.mockReset();
});
afterEach(cleanup);

describe('WorkersSection', () => {
  it('says there are no workers yet, and what a worker needs', async () => {
    mocks.workers.list.mockResolvedValue({ workers: [], serverVersion: '0.14.0' });
    show();
    expect(await screen.findByText('No workers yet')).toBeTruthy();
    expect(screen.getByText(/the same image as this server, version 0\.14\.0/)).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Workers' })).toBeNull();
  });

  it('lists each worker with its state, version, GPUs, slots, jobs and last call', async () => {
    mocks.workers.list.mockResolvedValue({
      workers: [
        worker(),
        worker({
          id: 'k2',
          name: 'Cellar',
          state: 'needs-update',
          appVersion: '0.13.0',
          gpus: [],
          maxSlots: 1,
          encodeSlots: 4,
          cpuEncodes: false,
          currentJobs: 0,
        }),
        worker({
          id: 'k3',
          name: 'Shed',
          state: 'new',
          appVersion: null,
          gpus: [],
          encodeSlots: null,
          lastSeenAt: null,
          currentJobs: 0,
        }),
      ],
      serverVersion: '0.14.0',
    });
    show();
    const table = await screen.findByRole('region', { name: 'Workers' });
    const rows = within(table).getAllByRole('row').slice(1);
    const cells = (r: HTMLElement) =>
      [...r.querySelectorAll('td:not(.workers-actions)')].map((td) => td.textContent);
    expect(rows.map(cells)).toEqual([
      ['Attic', 'Online', '0.14.0', 'GPU 0 · Test GPU', '2', '1', 'just now'],
      ['Cellar', 'Needs update', '0.13.0', 'None', '1 of 4, GPU only', '0', 'just now'],
      ['Shed', 'Not connected', '—', 'None', '—', '0', 'Never'],
    ]);
    expect(screen.queryByText('No workers yet')).toBeNull();
  });

  it('a failed load says why and tries again', async () => {
    mocks.workers.list.mockRejectedValueOnce(new Error('offline'));
    show();
    expect((await screen.findByRole('alert')).textContent).toContain('Could not load the workers');
    mocks.workers.list.mockResolvedValue({ workers: [], serverVersion: '0.14.0' });
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No workers yet')).toBeTruthy();
  });

  it('adds a worker and shows its token once, with a compose file and the plain-HTTP warning', async () => {
    mocks.workers.list.mockResolvedValue({ workers: [], serverVersion: '0.14.0' });
    mocks.workers.add.mockResolvedValue({
      worker: worker({ state: 'new', name: 'Attic' }),
      token: 'tcd_secret',
    });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Add worker' }));
    const dialog = screen.getByRole('dialog', { name: 'Add a worker' });
    // jsdom serves the page over http: the warning says what that means for a worker.
    expect(within(dialog).getByText(/reached over plain HTTP/)).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText(/Name/), { target: { value: ' Attic ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add worker' }));
    await waitFor(() => expect(mocks.workers.add).toHaveBeenCalledWith({ name: 'Attic' }));
    const reveal = await screen.findByRole('region', { name: '“Attic” added' });
    expect(within(reveal).getByText('tcd_secret')).toBeTruthy();
    const compose = reveal.querySelector('pre')?.textContent ?? '';
    expect(compose).toContain('image: ghcr.io/transcoda/transcoda:0.14.0');
    expect(compose).toContain('TRANSCODA_MODE: worker');
    expect(compose).toContain('TRANSCODA_WORKER_TOKEN: "tcd_secret"');
    expect(compose).toContain(`TRANSCODA_SERVER_URL: "${window.location.origin}"`);
    expect(within(reveal).getByText(/reached over plain HTTP/)).toBeTruthy();
    fireEvent.click(within(reveal).getByRole('button', { name: "I've saved it" }));
    expect(screen.queryByText('tcd_secret')).toBeNull();
  });

  it('checks the name before asking, and says when another worker has it', async () => {
    mocks.workers.list.mockResolvedValue({ workers: [], serverVersion: '0.14.0' });
    mocks.workers.add.mockRejectedValue(
      new ORPCError('WORKER_NAME_TAKEN', { defined: true, status: 409, message: 'taken' }),
    );
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Add worker' }));
    const dialog = screen.getByRole('dialog', { name: 'Add a worker' });
    fireEvent.change(within(dialog).getByLabelText(/Name/), { target: { value: 'a"b' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add worker' }));
    expect(within(dialog).getByText(/Use 1 to 64 letters/)).toBeTruthy();
    expect(mocks.workers.add).not.toHaveBeenCalled();
    fireEvent.change(within(dialog).getByLabelText(/Name/), { target: { value: 'Attic' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add worker' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe(
      'Another worker already has this name',
    );
  });

  it('disables and enables a worker from its menu', async () => {
    mocks.workers.list.mockResolvedValue({
      workers: [worker(), worker({ id: 'k2', name: 'Cellar', state: 'disabled' })],
      serverVersion: '0.14.0',
    });
    mocks.workers.setEnabled.mockResolvedValue(worker());
    show();
    await screen.findByRole('region', { name: 'Workers' });
    pick('Attic', 'Disable');
    await waitFor(() =>
      expect(mocks.workers.setEnabled).toHaveBeenCalledWith({ id: 'k1', enabled: false }),
    );
    pick('Cellar', 'Enable');
    await waitFor(() =>
      expect(mocks.workers.setEnabled).toHaveBeenCalledWith({ id: 'k2', enabled: true }),
    );
  });

  it('removes a worker after asking', async () => {
    mocks.workers.list.mockResolvedValue({ workers: [worker()], serverVersion: '0.14.0' });
    mocks.workers.remove.mockResolvedValue({ ok: true });
    show();
    await screen.findByRole('region', { name: 'Workers' });
    pick('Attic', 'Remove');
    const dialog = screen.getByRole('dialog', { name: 'Remove Attic?' });
    expect(within(dialog).getByText(/token stops working at once/)).toBeTruthy();
    expect(mocks.workers.remove).not.toHaveBeenCalled();
    mocks.workers.list.mockResolvedValue({ workers: [], serverVersion: '0.14.0' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(mocks.workers.remove).toHaveBeenCalledWith({ id: 'k1' }));
    expect(await screen.findByText('No workers yet')).toBeTruthy();
  });
});

describe('slotsText', () => {
  it('shows the limit only when it is below what the worker offers', () => {
    expect(slotsText({ encodeSlots: 2, maxSlots: 4, cpuEncodes: true })).toBe('2');
    expect(slotsText({ encodeSlots: 4, maxSlots: 0, cpuEncodes: true })).toBe('0 of 4');
    expect(slotsText({ encodeSlots: null, maxSlots: null, cpuEncodes: false })).toBe('—, GPU only');
  });
});

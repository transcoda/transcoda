import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import type { Worker } from '@transcoda/contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ workers: { list: vi.fn() } }));
vi.mock('../api/client.ts', async () => {
  const orpc = await import('@orpc/client');
  return { api: mocks, isDefinedError: orpc.isDefinedError, safe: orpc.safe };
});

import { renderAt } from '../testing/render.tsx';
import { slotsText, WorkersSection } from './WorkersSection.tsx';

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

beforeEach(() => {
  mocks.workers.list.mockReset();
});
afterEach(cleanup);

describe('WorkersSection', () => {
  it('says there are no workers yet, and what a worker will need', async () => {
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
    expect(rows.map((r) => [...r.querySelectorAll('td')].map((td) => td.textContent))).toEqual([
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
});

describe('slotsText', () => {
  it('shows the limit only when it is below what the worker offers', () => {
    expect(slotsText({ encodeSlots: 2, maxSlots: 4, cpuEncodes: true })).toBe('2');
    expect(slotsText({ encodeSlots: 4, maxSlots: 0, cpuEncodes: true })).toBe('0 of 4');
    expect(slotsText({ encodeSlots: null, maxSlots: null, cpuEncodes: false })).toBe('—, GPU only');
  });
});

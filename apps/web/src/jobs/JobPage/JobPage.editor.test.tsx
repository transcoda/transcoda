import { act, cleanup, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  jobs: { get: vi.fn(), log: vi.fn() },
  workflows: { get: vi.fn(), list: vi.fn() },
  libraries: { get: vi.fn() },
  nodes: { list: vi.fn() },
  queue: { status: vi.fn() },
  events: { subscribe: vi.fn() },
}));
vi.mock('../../api/client.ts', async () => {
  const orpc = await import('@orpc/client');
  return { api: mocks, isDefinedError: orpc.isDefinedError, safe: orpc.safe };
});

import { Route } from 'wouter';
import { resetCatalogCache } from '../../hooks/use-catalog.ts';
import { EventsProvider } from '../../hooks/use-events.ts';
import { fakeEventSource } from '../../testing/fake-event-stream.ts';
import { nodesFixture } from '../../testing/fixtures/catalog.ts';
import { jobDetail, runningJobDetail } from '../../testing/fixtures/trace.ts';
import { renderAt } from '../../testing/render.tsx';
import { JobPage } from './JobPage.tsx';

beforeEach(() => {
  resetCatalogCache();
  mocks.events.subscribe.mockReset().mockImplementation(fakeEventSource().subscribe);
  mocks.nodes.list.mockReset().mockResolvedValue({ nodes: nodesFixture });
  mocks.workflows.get.mockReset().mockResolvedValue({ id: 'w1', name: 'TV cleanup' });
  mocks.workflows.list
    .mockReset()
    .mockResolvedValue({ workflows: [{ id: 'w1', active: { version: 7, runnable: true } }] });
  mocks.jobs.get.mockReset().mockResolvedValue(jobDetail());
  mocks.jobs.log.mockReset().mockResolvedValue({ log: '' });
  mocks.libraries.get.mockReset();
  mocks.queue.status
    .mockReset()
    .mockResolvedValue({ paused: false, lanes: { encode: null, quick: null }, preparing: [] });
});
afterEach(() => cleanup());

async function open() {
  renderAt(
    '/jobs/j1',
    <EventsProvider>
      <Route path="/jobs/:id">
        <JobPage />
      </Route>
    </EventsProvider>,
  );
  await screen.findByRole('heading', { level: 1, name: 'Otter and Finch' });
  await act(async () => {});
}

describe('JobPage: Open in editor', () => {
  it("a finished job opens its workflow's editor with its file pinned", async () => {
    await open();
    const link = screen.getByRole('link', { name: 'Open in editor' });
    expect(link.getAttribute('href')).toBe('/workflows/w1?job=j1');
  });

  it('a running job does not offer it', async () => {
    mocks.jobs.get.mockResolvedValue(runningJobDetail());
    await open();
    expect(screen.queryByRole('link', { name: 'Open in editor' })).toBeNull();
  });

  it('nor does a job whose workflow was deleted', async () => {
    mocks.workflows.list.mockResolvedValue({ workflows: [{ id: 'w2', active: null }] });
    await open();
    expect(screen.queryByRole('link', { name: 'Open in editor' })).toBeNull();
  });
});

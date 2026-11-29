import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  jobs: {
    get: vi.fn(),
    log: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    cancel: vi.fn(),
    queue: vi.fn(),
  },
  workflows: { get: vi.fn(), list: vi.fn() },
  libraries: { get: vi.fn() },
  nodes: { list: vi.fn() },
  queue: { status: vi.fn() },
  events: { subscribe: vi.fn() },
  recycle: { restore: vi.fn() },
}));
vi.mock('../../api/client.ts', async () => {
  const orpc = await import('@orpc/client');
  return { api: mocks, isDefinedError: orpc.isDefinedError, safe: orpc.safe };
});

import { Route, Switch } from 'wouter';
import { resetCatalogCache } from '../../hooks/use-catalog.ts';
import { EventsProvider } from '../../hooks/use-events.ts';
import { fakeEventSource } from '../../testing/fake-event-stream.ts';
import { nodesFixture } from '../../testing/fixtures/catalog.ts';
import {
  ELSE_PATH,
  ELSE_TRACE,
  entry,
  jobDetail,
  NO_CHANGES,
  SUB_ID,
  SUB_VERSION,
  TRACE,
  traceSub,
} from '../../testing/fixtures/trace.ts';
import { renderAt } from '../../testing/render.tsx';
import { JobPage } from './JobPage.tsx';

beforeEach(() => {
  resetCatalogCache();
  const fake = fakeEventSource();
  mocks.events.subscribe.mockReset().mockImplementation(fake.subscribe);
  mocks.nodes.list.mockReset().mockResolvedValue({ nodes: nodesFixture });
  mocks.workflows.get.mockReset().mockResolvedValue({
    id: SUB_ID,
    name: 'Language cleanup',
    kind: 'subworkflow',
    version: SUB_VERSION,
    graph: traceSub(),
  });
  mocks.workflows.list.mockReset().mockResolvedValue({ workflows: [] });
  mocks.jobs.get.mockReset().mockResolvedValue(jobDetail({ state: 'done' }));
  mocks.jobs.log.mockReset().mockResolvedValue({ log: '' });
  mocks.queue.status
    .mockReset()
    .mockResolvedValue({ paused: false, lanes: { encode: null, quick: null }, preparing: [] });
});
afterEach(cleanup);

async function open() {
  renderAt(
    '/jobs/j1',
    <EventsProvider>
      <Switch>
        <Route path="/jobs/:id">
          <JobPage />
        </Route>
      </Switch>
    </EventsProvider>,
  );
  await screen.findByRole('heading', { level: 1 });
  await act(async () => {});
  return screen.getByRole('region', { name: 'Workflow trace' });
}

const detail = () => screen.getByRole('complementary', { name: 'Selected node' });
const nodeHeading = () => within(detail()).getByRole('heading', { level: 3 }).textContent;

describe('JobPage: stepping through the path', () => {
  it('starts with nothing selected and steps from the trigger with Next', async () => {
    const panel = await open();
    expect(within(panel).getByText('9 steps')).toBeTruthy();
    expect(within(detail()).getByText(/Press Next or pick a node/)).toBeTruthy();
    fireEvent.click(within(panel).getByRole('button', { name: 'Next' }));
    expect(within(panel).getByText('Step 1 of 9')).toBeTruthy();
    expect(nodeHeading()).toContain('Manual input');
    expect(within(detail()).getByText('The file entered the workflow here')).toBeTruthy();
    expect(
      (within(panel).getByRole('button', { name: 'Previous' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('shows the input, decision, findings and output of each node from the trace', async () => {
    const panel = await open();
    const next = within(panel).getByRole('button', { name: 'Next' });
    fireEvent.click(next);
    fireEvent.click(next);
    expect(nodeHeading()).toContain('Video is');
    const d = detail();
    expect(within(d).getByText('From Manual input · File')).toBeTruthy();
    expect(within(d).getByText('Left by Yes')).toBeTruthy();
    expect(within(d).getByText('already HEVC ≤ 8 Mb/s')).toBeTruthy();
    expect(within(d).getByText('codec')).toBeTruthy();
    expect(within(d).getByText('hevc')).toBeTruthy();
    expect(within(d).getByText('On to Run sub-workflow')).toBeTruthy();
  });

  it('shows the tracks and settings a node got, and what the trace left out (#336)', async () => {
    const trace = TRACE.map((e) =>
      e.nodeId === 'vi'
        ? {
            ...e,
            input: {
              tracks: [
                {
                  index: 0,
                  type: 'video' as const,
                  codec: 'hevc',
                  language: null,
                  default: true,
                  forced: false,
                },
                {
                  index: 2,
                  type: 'audio' as const,
                  codec: 'ac3',
                  language: 'jpn',
                  default: false,
                  forced: false,
                },
              ],
              tracksCut: 1,
              settings: { maxKbps: 8000 },
              settingsCut: 2,
            },
          }
        : e,
    );
    mocks.jobs.get.mockResolvedValue(jobDetail({ state: 'done', trace }));
    const panel = await open();
    const next = within(panel).getByRole('button', { name: 'Next' });
    fireEvent.click(next);
    expect(within(detail()).queryByText('Tracks')).toBeNull();
    fireEvent.click(next);
    const d = detail();
    expect(within(d).getByText('Tracks')).toBeTruthy();
    expect(within(d).getByText('Video 1 · HEVC · default')).toBeTruthy();
    expect(within(d).getByText('Audio 1 · AC-3 · Japanese')).toBeTruthy();
    expect(within(d).getByText('1 more track the trace left out')).toBeTruthy();
    expect(within(d).getByText('Settings')).toBeTruthy();
    expect(within(d).getByText('maxKbps')).toBeTruthy();
    expect(within(d).getByText('8000')).toBeTruthy();
    expect(within(d).getByText('2 more settings the trace left out')).toBeTruthy();
  });

  it('steps with the arrow keys, Home and End while focus is in the panel', async () => {
    const panel = await open();
    const next = within(panel).getByRole('button', { name: 'Next' });
    fireEvent.keyDown(next, { key: 'ArrowRight' });
    fireEvent.keyDown(next, { key: 'ArrowRight' });
    expect(within(panel).getByText('Step 2 of 9')).toBeTruthy();
    fireEvent.keyDown(next, { key: 'End' });
    expect(within(panel).getByText('Step 9 of 9')).toBeTruthy();
    expect(within(detail()).getByText('The file left the workflow here')).toBeTruthy();
    expect((next as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(next, { key: 'ArrowLeft' });
    expect(within(panel).getByText('Step 8 of 9')).toBeTruthy();
    fireEvent.keyDown(next, { key: 'Home' });
    expect(within(panel).getByText('Step 1 of 9')).toBeTruthy();
  });

  it('steps into a sub-workflow, opening it below, and keeps the steps list in step', async () => {
    const panel = await open();
    const next = within(panel).getByRole('button', { name: 'Next' });
    for (let i = 0; i < 4; i++) fireEvent.click(next);
    await act(async () => {});
    expect(nodeHeading()).toContain('Keep languages');
    expect(within(detail()).getByText('In Language cleanup')).toBeTruthy();
    expect(within(detail()).getByText('From Start of Language cleanup · File')).toBeTruthy();
    expect(screen.getByRole('region', { name: /^Inside / })).toBeTruthy();
    const steps = screen.getByRole('list', { name: 'What the workflow did' });
    const pressed = within(steps)
      .getAllByRole('button', { pressed: true })
      .map((b) => b.textContent);
    expect(pressed).toHaveLength(1);
    expect(pressed[0]).toContain('Keep languages');
  });

  it('follows a node picked in the steps list', async () => {
    const panel = await open();
    const steps = screen.getByRole('list', { name: 'What the workflow did' });
    fireEvent.click(within(steps).getByRole('button', { name: /Cover and attachments/ }));
    expect(within(panel).getByText('Step 7 of 9')).toBeTruthy();
    expect(nodeHeading()).toContain('Cover and attachments');
    expect(within(detail()).getByText('From Run sub-workflow · File')).toBeTruthy();
  });

  it('an Encode video that changes the picture says what it makes under Output (#330)', async () => {
    const converted = {
      index: 0,
      type: 'video' as const,
      codec: 'hevc',
      language: null,
      forced: false,
      from: 'h264',
      encoder: 'libx265',
      quality: 24,
      preset: null,
      bitrateKbps: null,
      channels: null,
      pixelFormat: 'yuv420p',
      videoFilters: { deinterlace: true as const, scale: { width: 1280, height: 720 } },
    };
    const trace = ELSE_TRACE.map((e) =>
      e.nodeId === 'ev'
        ? entry(e.seq, 'ev', 'build', 'file', e.reason, {
            changes: { ...NO_CHANGES, converted: [converted] },
          })
        : e,
    );
    mocks.jobs.get.mockResolvedValue(jobDetail({ state: 'done', path: ELSE_PATH, trace }));
    const panel = await open();
    const next = within(panel).getByRole('button', { name: 'Next' });
    for (let i = 0; i < 3; i++) fireEvent.click(next);
    expect(nodeHeading()).toContain('Encode video');
    expect(
      within(detail()).getByText('After: HEVC 8-bit, 720p, libx265, CRF 24, deinterlaced'),
    ).toBeTruthy();
  });
});

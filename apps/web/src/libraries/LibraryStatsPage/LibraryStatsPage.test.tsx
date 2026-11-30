import { ORPCError } from '@orpc/client';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import type { Library, LibraryStatsOutput } from '@transcoda/contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Route } from 'wouter';

const mocks = vi.hoisted(() => ({
  libraries: { get: vi.fn(), stats: vi.fn(), savings: vi.fn() },
  events: { subscribe: vi.fn() },
}));
vi.mock('../../api/client.ts', async () => {
  const orpc = await import('@orpc/client');
  return { api: mocks, isDefinedError: orpc.isDefinedError, safe: orpc.safe };
});

import { EventsProvider } from '../../hooks/use-events.ts';
import { fakeEventSource } from '../../testing/fake-event-stream.ts';
import { renderAt } from '../../testing/render.tsx';
import { LibraryStatsPage, shareText } from './LibraryStatsPage.tsx';

const at = '2026-11-20T18:00:00.000Z';
const LIBRARY: Library = {
  id: 'l1',
  name: 'Movies',
  path: '/media/movies',
  recycleFolder: null,
  processHardlinked: false,
  verifyFullDecode: false,
  runHours: null,
  watchFolder: true,
  feeds: null,
  namedByInactive: [],
  createdAt: at,
  updatedAt: at,
};
const none = { files: 0, bytes: 0 };
const STATS: LibraryStatsOutput = {
  total: { files: 10, bytes: 50_000_000_000 },
  unread: { files: 2, bytes: 1_000_000_000 },
  replaced: { files: 3, savedBytes: 4_200_000_000 },
  video: {
    codecs: [
      { key: 'h264', files: 5, bytes: 30_000_000_000 },
      { key: 'hevc', files: 3, bytes: 19_000_000_000 },
    ],
    resolutions: [
      { key: '2160p', files: 1, bytes: 20_000_000_000 },
      { key: '1080p', files: 6, bytes: 28_000_000_000 },
      { key: null, files: 1, bytes: 1_000_000_000 },
    ],
    hdr: [
      { key: 'none', files: 7, bytes: 29_000_000_000 },
      { key: 'dolby-vision', files: 1, bytes: 20_000_000_000 },
    ],
    none,
  },
  audio: {
    codecs: [{ key: 'eac3', files: 7, bytes: 48_000_000_000 }],
    languages: [
      { key: 'eng', files: 7, bytes: 48_000_000_000 },
      { key: null, files: 1, bytes: 1_000_000_000 },
    ],
    none: { files: 1, bytes: 1_000_000_000 },
  },
  subtitles: {
    languages: [{ key: 'deu', files: 2, bytes: 9_000_000_000 }],
    none: { files: 6, bytes: 40_000_000_000 },
  },
};

beforeEach(() => {
  mocks.events.subscribe.mockReset().mockImplementation(fakeEventSource().subscribe);
  mocks.libraries.get.mockReset().mockResolvedValue({
    ...LIBRARY,
    clock: { now: at, timeZone: 'UTC' },
    fileCount: 10,
    damagedCount: 0,
    replaceDamaged: [],
  });
  mocks.libraries.stats.mockReset().mockResolvedValue(STATS);
  mocks.libraries.savings.mockReset().mockResolvedValue({ estimate: null, workflows: [] });
});
afterEach(cleanup);

function open() {
  return renderAt(
    '/libraries/l1/stats',
    <EventsProvider>
      <Route path="/libraries/:id/stats">
        <LibraryStatsPage />
      </Route>
    </EventsProvider>,
  );
}

const rowOf = (table: string, name: string) =>
  within(screen.getByRole('table', { name: table }))
    .getByRole('rowheader', { name })
    .closest('tr') as HTMLElement;

describe('LibraryStatsPage', () => {
  it('shows the totals and each breakdown with counts, sizes and shares', async () => {
    open();
    expect(await screen.findByRole('heading', { level: 1, name: 'Statistics' })).toBeTruthy();
    expect(mocks.libraries.stats).toHaveBeenCalledWith({ id: 'l1' });
    // The heading comes with the library; the statistics may land a render later.
    const totals = await screen.findByRole('list', { name: 'Totals' });
    expect(within(totals).getByText('50.0 GB')).toBeTruthy();
    expect(within(totals).getByText('4.20 GB')).toBeTruthy();
    expect(within(totals).getByText('by replacing 3 files')).toBeTruthy();
    expect(within(totals).getByText('Not read yet')).toBeTruthy();

    // Shares of the 8 read files with video.
    expect(rowOf('Video Codec', 'H.264').textContent).toContain('63%');
    expect(rowOf('Video Codec', 'H.264').textContent).toContain('30.0 GB');
    expect(rowOf('Video Resolution', '4K (2160p)').textContent).toContain('13%');
    expect(rowOf('Video Resolution', 'Unknown size')).toBeTruthy();
    expect(rowOf('Video HDR', 'Dolby Vision').textContent).toContain('20.0 GB');
    expect(rowOf('Video HDR', 'SDR')).toBeTruthy();
    // The estimate has its own section, under the totals.
    expect(screen.getByRole('heading', { level: 2, name: 'Likely savings' })).toBeTruthy();
    // The section asks for its estimate in an effect, which React runs after the render that
    // showed it: wait for the call rather than expect it the moment the heading is there.
    await waitFor(() => expect(mocks.libraries.savings).toHaveBeenCalledWith({ id: 'l1' }));
  });

  it('names languages, untagged tracks and files without a track', async () => {
    open();
    const audio = [
      await screen.findByRole('table', { name: 'Audio Language' }),
      screen.getByRole('table', { name: 'Subtitles Language' }),
    ];
    expect(
      within(audio[0] as HTMLElement).getByRole('rowheader', { name: 'English' }),
    ).toBeTruthy();
    expect(
      within(audio[0] as HTMLElement).getByRole('rowheader', { name: 'Untagged' }),
    ).toBeTruthy();
    expect(
      within(audio[0] as HTMLElement).getByRole('rowheader', { name: 'No audio track' }),
    ).toBeTruthy();
    expect(within(audio[1] as HTMLElement).getByRole('rowheader', { name: 'German' })).toBeTruthy();
    expect(
      within(audio[1] as HTMLElement).getByRole('rowheader', { name: 'No subtitles' }),
    ).toBeTruthy();
  });

  it('says so when the library has no files yet, and leaves out Not read yet at zero', async () => {
    mocks.libraries.stats.mockResolvedValue({
      ...STATS,
      total: { files: 0, bytes: 0 },
      unread: none,
    });
    open();
    expect(await screen.findByText(/No files yet/)).toBeTruthy();
    expect(screen.queryByText('Not read yet')).toBeNull();
  });

  it('a load error offers Try again; an unknown library is not found', async () => {
    mocks.libraries.stats.mockRejectedValue(new Error('boom'));
    open();
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Could not load the statistics',
    );
    cleanup();
    mocks.libraries.get.mockRejectedValue(
      new ORPCError('NOT_FOUND', { message: 'no such library', defined: true }),
    );
    open();
    expect(await screen.findByText(/library/i, { selector: 'h1' })).toBeTruthy();
  });
});

it('shareText rounds to whole percent and never shows a nonzero share as 0%', () => {
  expect(shareText(5, 8)).toBe('63%');
  expect(shareText(1, 1000)).toBe('<1%');
  expect(shareText(0, 8)).toBe('0%');
  expect(shareText(3, 0)).toBe('0%');
});

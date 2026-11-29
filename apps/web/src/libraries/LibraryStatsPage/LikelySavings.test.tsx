import { ORPCError } from '@orpc/client';
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import type { LibrarySavingsOutput, SavingsEstimate, SavingsResult } from '@transcoda/contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  libraries: { savings: vi.fn(), estimateSavings: vi.fn(), cancelSavings: vi.fn() },
}));
vi.mock('../../api/client.ts', async () => {
  const orpc = await import('@orpc/client');
  return { api: mocks, isDefinedError: orpc.isDefinedError, safe: orpc.safe };
});

import { renderAt } from '../../testing/render.tsx';
import { LikelySavings, rangeText, ratioText, signedBytes } from './LikelySavings.tsx';
import { SAVINGS_POLL_MS } from './use-savings.ts';

const at = '2026-11-20T18:00:00.000Z';
const none = { files: 0, bytes: 0 };
const WORKFLOWS: LibrarySavingsOutput['workflows'] = [
  { id: 'w1', name: 'Shrink', version: 4, feeds: true },
  { id: 'w2', name: 'Smaller', version: 2, feeds: false },
];
const RESULT: SavingsResult = {
  files: { files: 10, bytes: 60_000_000_000 },
  unread: { files: 1, bytes: 1_000_000_000 },
  alreadyProcessed: { files: 2, bytes: 8_000_000_000 },
  noReplace: { files: 2, bytes: 6_000_000_000 },
  tracksOnly: none,
  unknown: { files: 1, bytes: 5_000_000_000 },
  unknownReasons: [
    { reason: "Is wanted can't run: plugin steps are not run for an estimate", files: 1 },
  ],
  encode: { files: 4, bytes: 40_000_000_000 },
  estimated: { files: 3, bytes: 30_000_000_000 },
  saving: { low: 12_000_000_000, middle: 15_000_000_000, high: 18_000_000_000 },
  classes: [
    {
      sourceCodec: 'h264',
      resolution: '1080p',
      encoder: 'libx265',
      settings: ['crf 24', 'preset medium'],
      results: 12,
      ratio: { low: 0.4, middle: 0.5, high: 0.6 },
      files: 3,
      bytes: 30_000_000_000,
      saving: { low: 12_000_000_000, middle: 15_000_000_000, high: 18_000_000_000 },
    },
    {
      sourceCodec: 'mpeg2video',
      resolution: 'sd',
      encoder: 'libx265',
      settings: ['crf 24', 'preset medium'],
      results: 2,
      ratio: null,
      files: 1,
      bytes: 10_000_000_000,
      saving: null,
    },
  ],
  measured: 40,
  minResults: 5,
};
const estimate = (over: Partial<SavingsEstimate> = {}): SavingsEstimate => ({
  workflow: { id: 'w1', name: 'Shrink', version: 4 },
  state: 'done',
  startedAt: at,
  finishedAt: at,
  progress: { done: 10, total: 10 },
  error: null,
  result: RESULT,
  ...over,
});

beforeEach(() => {
  mocks.libraries.savings.mockReset().mockResolvedValue({ estimate: null, workflows: WORKFLOWS });
  mocks.libraries.estimateSavings.mockReset().mockResolvedValue(estimate({ state: 'running' }));
  mocks.libraries.cancelSavings.mockReset().mockResolvedValue({ ok: true });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const open = () => renderAt('/libraries/l1/stats', <LikelySavings libraryId="l1" />);

describe('LikelySavings', () => {
  it('estimates the workflow that feeds the library by default', async () => {
    open();
    const button = await screen.findByRole('button', { name: 'Estimate' });
    expect(screen.getByRole('button', { name: /Workflow/ }).textContent).toContain(
      'Shrink v4 (feeds this library)',
    );
    fireEvent.click(button);
    expect(mocks.libraries.estimateSavings).toHaveBeenCalledWith({ id: 'l1', workflowId: 'w1' });
  });

  it('shows the range as an estimate, what it rests on, and every file in one count', async () => {
    mocks.libraries.savings.mockResolvedValue({ estimate: estimate(), workflows: WORKFLOWS });
    open();
    expect(await screen.findByText('12.0 GB to 18.0 GB')).toBeTruthy();
    expect(screen.getByText('Likely saving · estimate')).toBeTruthy();
    expect(screen.getByText(/about 15.0 GB in the middle/)).toBeTruthy();
    expect(
      screen.getByText(/From 3 files \(30.0 GB\) it would encode, sized by 40 measured/),
    ).toBeTruthy();
    const counts = screen.getByRole('table', { name: 'Files by what the workflow would do' });
    const names = within(counts)
      .getAllByRole('rowheader')
      .map((h) => h.textContent);
    expect(names).toEqual([
      'Would encode: estimated',
      'Would encode: not enough results yet',
      'Would not replace',
      'Already processed by this workflow',
      'Could not tell',
      'Not read yet',
    ]);
    expect(screen.getByRole('list', { name: 'Why it could not tell' }).textContent).toContain(
      'plugin steps are not run for an estimate',
    );
    fireEvent.click(screen.getByRole('button', { name: /By kind of file/ }));
    const kinds = screen.getByRole('table', { name: 'Likely saving by kind of file' });
    expect(within(kinds).getByText('H.264 · 1080p → libx265')).toBeTruthy();
    expect(within(kinds).getByText('40–60%')).toBeTruthy();
    expect(within(kinds).getByText('Not enough results yet (2 of 5)')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Estimate again' })).toBeTruthy();
  });

  it('says why there is no range instead of guessing', async () => {
    mocks.libraries.savings.mockResolvedValue({
      estimate: estimate({
        result: { ...RESULT, estimated: none, saving: null, classes: [RESULT.classes[1]] } as never,
      }),
      workflows: WORKFLOWS,
    });
    open();
    expect(
      await screen.findByText(/None of the 4 files it would encode has 5 measured results/),
    ).toBeTruthy();
    expect(screen.queryByText('Likely saving · estimate')).toBeNull();
    expect(screen.queryByText(/measured results\. Each range/)).toBeNull();
  });

  it('follows a running estimate and can stop it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const running = estimate({
      state: 'running',
      result: null,
      progress: { done: 250, total: 1000 },
    });
    mocks.libraries.savings.mockResolvedValue({ estimate: running, workflows: WORKFLOWS });
    open();
    const bar = await screen.findByRole('progressbar', { name: 'Estimate progress' });
    expect(bar.getAttribute('aria-valuenow')).toBe('25');
    expect(screen.getByText(/250 of 1,000/)).toBeTruthy();
    const calls = mocks.libraries.savings.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SAVINGS_POLL_MS);
    });
    expect(mocks.libraries.savings.mock.calls.length).toBeGreaterThan(calls);
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(mocks.libraries.cancelSavings).toHaveBeenCalledWith({ id: 'l1' });
  });

  it('says why a start was refused', async () => {
    mocks.libraries.estimateSavings.mockRejectedValue(
      new ORPCError('WORKFLOW_INVALID', { message: 'The workflow has errors', defined: true }),
    );
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Estimate' }));
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Could not estimate: The workflow has errors',
    );
  });

  it('asks for a workflow when there is none', async () => {
    mocks.libraries.savings.mockResolvedValue({ estimate: null, workflows: [] });
    open();
    expect(await screen.findByText(/No workflow yet/)).toBeTruthy();
  });
});

it('formats ranges, ratios and sizes that may be negative', () => {
  expect(rangeText({ low: 1_000_000_000, middle: 0, high: 2_000_000_000 })).toBe(
    '1.00 GB to 2.00 GB',
  );
  expect(rangeText({ low: 5000, middle: 5000, high: 5000 })).toBe('5.00 kB');
  expect(signedBytes(-1_500_000)).toBe('−1.50 MB');
  expect(ratioText({ low: 0.4, middle: 0.5, high: 0.6 })).toBe('40–60%');
  expect(ratioText({ low: 0.5, middle: 0.5, high: 0.5 })).toBe('50%');
});

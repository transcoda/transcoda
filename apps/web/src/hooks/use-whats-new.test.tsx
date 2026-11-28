import { act, cleanup, render, screen } from '@testing-library/react';
import type { WhatsNewOutput } from '@transcoda/contract';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ get: vi.fn(), seen: vi.fn() }));
vi.mock('../api/client.ts', () => ({
  api: { system: { whatsNew: { get: mocks.get, seen: mocks.seen } } },
}));

import { resetWhatsNew, useWhatsNew } from './use-whats-new.ts';

const status = (unseen: number): WhatsNewOutput => ({
  current: '1.4.0',
  releases: [{ version: '1.4.0', date: '2026-11-02', entries: [] }],
  unseen,
  changelogUrl: 'c',
});

let dismiss: (() => void) | null = null;

function Probe({ name }: { name: string }) {
  const { status: s, markSeen } = useWhatsNew();
  dismiss = markSeen;
  return <p>{`${name}: ${s ? s.unseen : 'unknown'}`}</p>;
}

beforeEach(() => {
  resetWhatsNew();
  mocks.get.mockReset();
  mocks.seen.mockReset();
});
afterEach(cleanup);

it('fetches once for every consumer', async () => {
  mocks.get.mockResolvedValue(status(2));
  render(
    <>
      <Probe name="a" />
      <Probe name="b" />
    </>,
  );
  expect(await screen.findByText('a: 2')).toBeTruthy();
  expect(screen.getByText('b: 2')).toBeTruthy();
  expect(mocks.get).toHaveBeenCalledTimes(1);
});

it('marking seen clears it for every consumer at once, and tells the server', async () => {
  mocks.get.mockResolvedValue(status(2));
  mocks.seen.mockResolvedValue(status(0));
  render(
    <>
      <Probe name="a" />
      <Probe name="b" />
    </>,
  );
  await screen.findByText('a: 2');
  await act(async () => dismiss?.());
  expect(screen.getByText('a: 0')).toBeTruthy();
  expect(screen.getByText('b: 0')).toBeTruthy();
  expect(mocks.seen).toHaveBeenCalledTimes(1);
});

it('nothing unseen: marking seen asks nothing', async () => {
  mocks.get.mockResolvedValue(status(0));
  render(<Probe name="a" />);
  await screen.findByText('a: 0');
  await act(async () => dismiss?.());
  expect(mocks.seen).not.toHaveBeenCalled();
});

it('an unreadable answer leaves it unknown', async () => {
  mocks.get.mockRejectedValue(new Error('down'));
  render(<Probe name="a" />);
  await act(async () => {});
  expect(screen.getByText('a: unknown')).toBeTruthy();
});

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { WhatsNewOutput } from '@transcoda/contract';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ get: vi.fn(), seen: vi.fn() }));
vi.mock('../api/client.ts', () => ({
  api: { system: { whatsNew: { get: mocks.get, seen: mocks.seen } } },
}));

import { resetWhatsNew } from '../hooks/use-whats-new.ts';
import { WhatsNewButton } from './WhatsNewButton.tsx';

const release = (version: string, text: string) => ({
  version,
  date: '2026-11-02',
  entries: [{ type: 'new' as const, text }],
});
const NOTES: WhatsNewOutput = {
  current: '0.10.0-dev+abc1234',
  releases: [
    release('0.10.0', 'Ten.'),
    release('0.9.0', 'Nine.'),
    release('0.8.0', 'Eight.'),
    release('0.7.0', 'Seven.'),
  ],
  unseen: 2,
  changelogUrl: 'https://github.com/transcoda/transcoda/blob/main/CHANGELOG.md',
};

beforeEach(() => {
  resetWhatsNew();
  mocks.get.mockReset().mockResolvedValue(NOTES);
  mocks.seen.mockReset().mockResolvedValue({ ...NOTES, unseen: 0 });
});
afterEach(cleanup);

it('after an update, names the newest release and opens only the unseen ones', async () => {
  render(<WhatsNewButton phone={false} />);
  fireEvent.click(await screen.findByRole('button', { name: "What's new in 0.10.0" }));
  const dialog = await screen.findByRole('dialog', { name: "What's new in Transcoda 0.10.0" });
  expect(within(dialog).getByText('2 releases since you last looked.')).toBeTruthy();
  expect(within(dialog).getByText('Ten.')).toBeTruthy();
  expect(within(dialog).getByText('Nine.')).toBeTruthy();
  expect(within(dialog).queryByText('Eight.')).toBeNull();
});

it('closing the notes marks them seen and the entry goes', async () => {
  render(<WhatsNewButton phone={false} />);
  fireEvent.click(await screen.findByRole('button', { name: "What's new in 0.10.0" }));
  fireEvent.click(await screen.findByRole('button', { name: 'Done' }));
  expect(mocks.seen).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByRole('button', { name: /What's new/ })).toBeNull();
});

it('on a phone it is the icon alone, named for screen readers', async () => {
  render(<WhatsNewButton phone />);
  const button = await screen.findByRole('button', { name: "What's new in 0.10.0" });
  expect(button.textContent).toBe('');
});

it('nothing new (a first install, a dev build of the same release): no entry', async () => {
  mocks.get.mockResolvedValue({ ...NOTES, unseen: 0 });
  const { container } = render(<WhatsNewButton phone={false} />);
  await waitFor(() => expect(mocks.get).toHaveBeenCalled());
  await Promise.resolve();
  expect(container.innerHTML).toBe('');
});

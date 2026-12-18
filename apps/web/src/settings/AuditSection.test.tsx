import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { AuditEntry, AuditListOutput } from '@transcoda/contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { settingsFixture } from './testing.ts';

const mocks = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn(), update: vi.fn() }));
vi.mock('../api/client.ts', () => ({
  api: {
    audit: { list: mocks.list },
    settings: { get: mocks.get, update: mocks.update },
  },
}));

import { renderAt } from '../testing/render.tsx';
import { AuditSection } from './AuditSection.tsx';

const at = new Date(Date.now() - 5 * 60 * 1000).toISOString();

const entry = (over: Partial<AuditEntry>): AuditEntry => ({
  id: 1,
  at,
  action: 'workflow.saved',
  actor: { kind: 'user', userId: 'u1', name: 'robin', tokenId: null, tokenName: null },
  via: 'session',
  ip: '192.0.2.10',
  target: { kind: 'workflow', id: 'w1', name: 'Shrink movies' },
  details: { version: 4 },
  ...over,
});

const page = (over: Partial<AuditListOutput> = {}): AuditListOutput => ({
  entries: [
    entry({
      id: 3,
      action: 'workflow.created',
      actor: { kind: 'token', userId: 'u1', name: 'robin', tokenId: 't1', tokenName: 'agent' },
      via: 'mcp',
      details: { version: 1 },
    }),
    entry({ id: 2 }),
    entry({
      id: 1,
      action: 'auth.sign_in_failed',
      actor: { kind: 'anonymous', userId: null, name: null, tokenId: null, tokenName: null },
      via: 'session',
      ip: '198.51.100.7',
      target: null,
      details: {},
    }),
  ],
  nextCursor: null,
  actors: [
    { key: 'token:t1', kind: 'token', label: 'agent' },
    { key: 'user:u1', kind: 'user', label: 'robin' },
  ],
  retentionDays: 180,
  ...over,
});

beforeEach(() => {
  mocks.list.mockReset().mockResolvedValue(page());
  mocks.get.mockReset().mockResolvedValue(settingsFixture());
  mocks.update.mockReset();
});
afterEach(cleanup);

const pick = (field: RegExp, option: string) => {
  fireEvent.click(screen.getByRole('button', { name: field }));
  fireEvent.click(screen.getByRole('option', { name: option }));
};

describe('AuditSection', () => {
  it('lists who did what, how and from where, newest first', async () => {
    renderAt('/settings/audit-log', <AuditSection />);
    const table = await screen.findByRole('table');
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    const first = within(rows[0] as HTMLElement);
    expect(first.getByText('agent')).toBeTruthy();
    expect(first.getByText('API token of robin')).toBeTruthy();
    expect(first.getByText('Created a workflow')).toBeTruthy();
    expect(first.getByText('v1')).toBeTruthy();
    expect(first.getByText('Shrink movies')).toBeTruthy();
    expect(first.getByText('MCP')).toBeTruthy();
    expect(first.getByText('5 min ago')).toBeTruthy();
    const failed = rows[2] as HTMLElement;
    expect(failed.className).toBe('is-failed');
    expect(within(failed).getByText('Not signed in')).toBeTruthy();
    expect(within(failed).getByText('Sign-in failed')).toBeTruthy();
    expect(within(failed).getByText('198.51.100.7')).toBeTruthy();
    expect(mocks.list).toHaveBeenCalledWith({ limit: 50 });
  });

  it('filters by area or action, by who and by time', async () => {
    renderAt('/settings/audit-log', <AuditSection />);
    await screen.findByRole('table');
    pick(/^Action /, 'Plugins: all');
    await waitFor(() => expect(mocks.list).toHaveBeenLastCalledWith({ limit: 50, area: 'plugin' }));
    pick(/^Action /, 'Workflows: Saved a workflow');
    pick(/^Who /, 'agent (API token)');
    pick(/^When /, 'Last 24 hours');
    await waitFor(() =>
      expect(mocks.list).toHaveBeenLastCalledWith({
        limit: 50,
        action: 'workflow.saved',
        actor: 'token:t1',
        since: expect.any(String),
      }),
    );
  });

  it('shows more from the cursor, below what is there', async () => {
    mocks.list
      .mockResolvedValueOnce(page({ nextCursor: 1 }))
      .mockResolvedValueOnce(page({ entries: [entry({ id: 0, ip: '203.0.113.5' })] }));
    renderAt('/settings/audit-log', <AuditSection />);
    fireEvent.click(await screen.findByRole('button', { name: 'Show more' }));
    expect(await screen.findByText('203.0.113.5')).toBeTruthy();
    expect(mocks.list).toHaveBeenLastCalledWith({ limit: 50, before: 1 });
    expect(screen.getAllByRole('row')).toHaveLength(5);
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  });

  it('says when nothing matches', async () => {
    mocks.list.mockResolvedValue(page({ entries: [] }));
    renderAt('/settings/audit-log', <AuditSection />);
    expect(await screen.findByText('No entries match.')).toBeTruthy();
  });

  it('a load error says why and offers Try again', async () => {
    mocks.list.mockRejectedValueOnce(new Error('offline'));
    renderAt('/settings/audit-log', <AuditSection />);
    expect(await screen.findByRole('alert')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('table')).toBeTruthy();
  });

  it('saves how long entries are kept', async () => {
    mocks.update.mockResolvedValue({
      ...settingsFixture(),
      audit: { retentionDays: { value: 30, default: 180, source: { kind: 'database' } } },
    });
    renderAt('/settings/audit-log', <AuditSection />);
    const days = (await screen.findByRole('spinbutton', {
      name: /keep entries for/i,
    })) as HTMLInputElement;
    expect(days.value).toBe('180');
    fireEvent.change(days, { target: { value: '30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledWith({ auditRetentionDays: 30 }));
  });
});

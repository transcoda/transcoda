import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthContext } from '../../auth/AuthProvider.tsx';
import { authValue, testUser } from '../../testing/auth.ts';
import { renderAt } from '../../testing/render.tsx';

const mocks = vi.hoisted(() => ({ versions: vi.fn() }));
vi.mock('../../api/client.ts', async () => {
  const orpc = await import('@orpc/client');
  return {
    api: { workflows: { versions: mocks.versions } },
    isDefinedError: orpc.isDefinedError,
    safe: orpc.safe,
  };
});

import { useVersionList, VersionsPanel } from './VersionsPanel.tsx';

/** The panel with the page's list (`useVersionList`), fetched while open as the page would. */
function WithList(props: Omit<Parameters<typeof VersionsPanel>[0], 'load' | 'onRetry'>) {
  const list = useVersionList(props.workflowId, props.open ? 'shown' : null);
  return <VersionsPanel {...props} load={list.load} onRetry={list.reload} />;
}

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

const auth = authValue({
  user: testUser({ username: 'jan', createdAt: minutesAgo(9999) }),
});

function renderPanel(props: Partial<Parameters<typeof WithList>[0]> = {}) {
  const onClose = vi.fn();
  const view = renderAt(
    '/workflows/wf1',
    <AuthContext.Provider value={auth}>
      <WithList
        open
        workflowId="wf1"
        currentVersion={8}
        viewing={8}
        activeVersion={null}
        onClose={onClose}
        {...props}
      />
    </AuthContext.Provider>,
  );
  return { ...view, onClose };
}

beforeEach(() => {
  mocks.versions.mockReset().mockResolvedValue({
    versions: [
      {
        version: 8,
        note: 'Layout only',
        createdBy: 'u1',
        by: { userId: 'u1', username: null, token: null },
        createdAt: minutesAgo(2),
      },
      {
        version: 7,
        note: null,
        createdBy: 'u1',
        by: { userId: 'u1', username: null, token: null },
        createdAt: minutesAgo(90),
        scriptChanges: { added: [], changed: ['s'], removed: [] },
      },
      {
        version: 6,
        note: 'Updated Bump 1→2',
        createdBy: 'system:upgrade',
        by: { userId: 'system:upgrade', username: null, token: null },
        createdAt: minutesAgo(200),
      },
      {
        version: 5,
        note: null,
        createdBy: 'u2',
        by: { userId: 'u2', username: null, token: null },
        createdAt: minutesAgo(300),
      },
    ],
  });
});
afterEach(cleanup);

describe('VersionsPanel', () => {
  it('marks the active row " · active" with a check icon; the current row still links to the plain route', async () => {
    renderPanel({ activeVersion: 7 });
    const panel = screen.getByRole('dialog', { name: 'Versions' });
    const links = await within(panel).findAllByRole('link');
    expect(links.map((l) => l.textContent)).toEqual([
      'v8 · Layout only · saved by you 2 min ago',
      'v7 · saved by you 1 h ago · script changed · active',
      'v6 · Updated Bump 1→2 · automatic update 3 h ago',
      'v5 · saved by another user 5 h ago',
    ]);
    expect(links[1]?.querySelector('svg')).not.toBeNull();
    expect(links[0]?.querySelector('svg')).toBeNull();
    expect(links[0]?.getAttribute('href')).toBe('/workflows/wf1');
  });

  it('lists versions newest first with note and relative time; who saved it ("you", "automatic update", "another user", never a raw id)', async () => {
    renderPanel({ viewing: 7 });
    const panel = screen.getByRole('dialog', { name: 'Versions' });
    const links = await within(panel).findAllByRole('link');
    expect(mocks.versions).toHaveBeenCalledWith({ id: 'wf1' });
    expect(links.map((l) => l.textContent)).toEqual([
      'v8 · Layout only · saved by you 2 min ago',
      'v7 · saved by you 1 h ago · script changed',
      'v6 · Updated Bump 1→2 · automatic update 3 h ago',
      'v5 · saved by another user 5 h ago',
    ]);
    expect(links.map((l) => l.getAttribute('href'))).toEqual([
      '/workflows/wf1',
      '/workflows/wf1?version=7',
      '/workflows/wf1?version=6',
      '/workflows/wf1?version=5',
    ]);
    expect(links[1]?.getAttribute('aria-current')).toBe('page');
    expect(links[0]?.hasAttribute('aria-current')).toBe(false);
  });

  it('a failed load shows the error inside the panel with "Try again"; Escape and a row click close it', async () => {
    mocks.versions.mockRejectedValueOnce(new Error('offline'));
    const { onClose } = renderPanel();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Could not load the versions');
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    const link = await screen.findByRole('link', { name: /^v7 ·/ });
    fireEvent.keyDown(link, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(link);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('has a Close button that closes the panel', async () => {
    const { onClose } = renderPanel();
    const panel = screen.getByRole('dialog', { name: 'Versions' });
    await within(panel).findAllByRole('link');
    fireEvent.click(within(panel).getByRole('button', { name: 'Close versions' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('renders nothing while closed', () => {
    renderPanel({ open: false });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mocks.versions).not.toHaveBeenCalled();
  });
});

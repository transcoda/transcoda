import { cleanup, screen } from '@testing-library/react';
import type { Library } from '@transcoda/contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthContext } from '../auth/AuthProvider.tsx';
import { authValue } from '../testing/auth.ts';
import { renderAt } from '../testing/render.tsx';

const mocks = vi.hoisted(() => ({
  libraries: { list: vi.fn(), get: vi.fn(), dismissNotices: vi.fn() },
  workflows: { list: vi.fn() },
  jobs: { list: vi.fn() },
  nodes: { list: vi.fn() },
}));
vi.mock('../api/client.ts', async () => {
  const orpc = await import('@orpc/client');
  return { api: mocks, isDefinedError: orpc.isDefinedError, safe: orpc.safe };
});

import { LibrariesPage } from './LibrariesPage.tsx';

const at = '2026-10-16T18:00:00.000Z';
const shows: Library = {
  id: 'l1',
  name: 'Shows',
  path: '/media/shows',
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

beforeEach(() => {
  mocks.libraries.list.mockReset().mockResolvedValue({ libraries: [], notices: [] });
  mocks.workflows.list.mockReset().mockResolvedValue({ workflows: [] });
  mocks.jobs.list.mockReset().mockResolvedValue({ jobs: [] });
  mocks.nodes.list.mockReset().mockResolvedValue({ nodes: [] });
});
afterEach(cleanup);

const asRole = (role: 'operator' | 'admin') =>
  renderAt(
    '/libraries',
    <AuthContext.Provider value={authValue({ role })}>
      <LibrariesPage />
    </AuthContext.Provider>,
  );

describe('LibrariesPage for a role without libraries:write', () => {
  it('says an admin adds the first library, with no button to add one', async () => {
    asRole('operator');
    expect(await screen.findByRole('heading', { name: 'No libraries yet' })).toBeTruthy();
    expect(screen.getByText(/An admin can add the first one\./)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add a library' })).toBeNull();
  });

  it('lists the libraries without the add button', async () => {
    mocks.libraries.list.mockResolvedValue({ libraries: [shows], notices: [] });
    asRole('operator');
    expect(await screen.findByRole('link', { name: 'Shows' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add a library' })).toBeNull();
  });

  it('an admin gets the call to action', async () => {
    asRole('admin');
    expect(await screen.findByRole('heading', { name: 'Add your first library' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add a library' })).toBeTruthy();
  });
});

import { ORPCError } from '@orpc/client';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chainMainReplace, otterFinchSub } from '../../testing/fixtures/graphs.ts';

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  list: vi.fn(),
  validate: vi.fn(),
  save: vi.fn(),
  rename: vi.fn(),
  versions: vi.fn(),
  activate: vi.fn(),
  deactivate: vi.fn(),
  jobsList: vi.fn(),
  jobsGet: vi.fn(),
  nodesList: vi.fn(),
  queue: vi.fn(),
  librariesList: vi.fn(),
  browse: vi.fn(),
}));
vi.mock('../../api/client.ts', async () => {
  const orpc = await import('@orpc/client');
  return {
    api: {
      workflows: {
        get: mocks.get,
        list: mocks.list,
        validate: mocks.validate,
        save: mocks.save,
        rename: mocks.rename,
        versions: mocks.versions,
        activate: mocks.activate,
        deactivate: mocks.deactivate,
      },
      nodes: { list: mocks.nodesList },
      jobs: { queue: mocks.queue, list: mocks.jobsList, get: mocks.jobsGet },
      libraries: { list: mocks.librariesList, browse: mocks.browse },
    },
    isDefinedError: orpc.isDefinedError,
    safe: orpc.safe,
  };
});

import {
  detail,
  loadedEditor,
  minutesAgo,
  paletteButton,
  renderEditor,
  setupEditorPageMocks,
} from './testing.tsx';

setupEditorPageMocks(mocks);
afterEach(cleanup);

const FILE = '/media/Movies/Harbor Lights/Harbor Lights.mkv';
const pastJob = (over: Record<string, unknown> = {}) => ({
  id: 'j0',
  fileName: 'Harbor Lights.mkv',
  filePath: FILE,
  workflowId: 'wf1',
  workflowName: 'Smoke',
  workflowVersion: 3,
  graph: chainMainReplace(),
  ...over,
});
const banner = () => screen.findByText(/^Dry runs use/);

beforeEach(() => {
  mocks.jobsGet.mockReset().mockResolvedValue(pastJob());
  mocks.queue.mockReset().mockResolvedValue({ runId: 'r1', jobIds: ['j1'] });
});

describe("EditorPage with a past job's file pinned (?job=)", () => {
  it('"Dry run again" dry runs the pinned file at once, forced, and opens the new job; a dirty draft is saved first', async () => {
    const view = await loadedEditor('/workflows/wf1?job=j0');
    expect(mocks.jobsGet).toHaveBeenCalledWith({ id: 'j0' });
    expect((await banner()).textContent).toContain(
      "Dry runs use Harbor Lights.mkv, from its job. It ran v3, the version you're editing.",
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Dry run again' }));
    await waitFor(() => expect(view.location()).toBe('/jobs/j1'));
    expect(mocks.queue).toHaveBeenCalledWith({
      path: FILE,
      workflowId: 'wf1',
      dryRun: true,
      force: true,
    });
    // No picker: the file was pinned.
    expect(screen.queryByRole('dialog', { name: 'Dry run Smoke on a file' })).toBeNull();

    view.navigate('/workflows/wf1?job=j0');
    await screen.findByRole('group', { name: /Action Keep languages/ });
    fireEvent.click(paletteButton('Action', 'Keep languages'));
    fireEvent.click(await screen.findByRole('button', { name: 'Save, then try' }));
    await waitFor(() => expect(mocks.queue).toHaveBeenCalledTimes(2));
    expect(mocks.save.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.queue.mock.invocationCallOrder[1] ?? 0,
    );
  });

  it('says when the job ran an older version, with a link to it that keeps the pin', async () => {
    mocks.jobsGet.mockResolvedValue(pastJob({ workflowVersion: 2 }));
    await loadedEditor('/workflows/wf1?job=j0');
    expect((await banner()).textContent).toContain("It ran v2; you're editing v3, the newest.");
    expect(screen.getByRole('link', { name: 'Open v2' }).getAttribute('href')).toBe(
      '/workflows/wf1?version=2&job=j0',
    );
  });

  it('a file that is gone: the banner says so, "Choose a file" opens the picker, and Unpin drops the pin', async () => {
    mocks.queue.mockRejectedValue(
      new ORPCError('PATH_REJECTED', {
        defined: true,
        status: 400,
        data: { path: FILE, reason: 'not found' },
      }),
    );
    const view = await loadedEditor('/workflows/wf1?job=j0');
    fireEvent.click(await screen.findByRole('button', { name: 'Dry run again' }));
    expect(
      await screen.findByText(
        'Harbor Lights.mkv is no longer there. Choose another file to dry run.',
      ),
    ).toBeTruthy();
    expect(view.location()).toBe('/workflows/wf1?job=j0');

    fireEvent.click(screen.getByRole('button', { name: 'Choose a file' }));
    expect(await screen.findByRole('dialog', { name: 'Dry run Smoke on a file' })).toBeTruthy();
    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'Dry run Smoke on a file' })).getByRole('button', {
        name: 'Cancel',
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Unpin' }));
    await waitFor(() => expect(view.location()).toBe('/workflows/wf1'));
    expect(screen.getByRole('button', { name: 'Dry run on a file' })).toBeTruthy();
    expect(screen.queryByText(/^Dry runs use/)).toBeNull();
  });

  it('a job that no longer exists: the banner says so and dry runs ask for a file', async () => {
    mocks.jobsGet.mockRejectedValue(
      new ORPCError('NOT_FOUND', { defined: true, status: 404, message: 'Job not found' }),
    );
    await loadedEditor('/workflows/wf1?job=j0');
    expect(
      await screen.findByText('The job this file was pinned from no longer exists.'),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Dry run on a file' })).toBeTruthy();
  });

  it('the versions panel and a past version keep the pin', async () => {
    mocks.versions.mockResolvedValue({
      versions: [
        {
          version: 3,
          note: null,
          createdBy: 'u1',
          by: { userId: 'u1', username: null, token: null },
          createdAt: minutesAgo(2),
        },
        {
          version: 2,
          note: null,
          createdBy: 'u1',
          by: { userId: 'u1', username: null, token: null },
          createdAt: minutesAgo(20),
        },
      ],
    });
    await loadedEditor('/workflows/wf1?job=j0');
    fireEvent.click(screen.getByRole('button', { name: /^v3 · / }));
    const row = await screen.findByRole('link', { name: /^v2/ });
    expect(row.getAttribute('href')).toBe('/workflows/wf1?version=2&job=j0');
  });

  it('in a sub-workflow: no dry run, and the banner leads back to the workflow with the file pinned', async () => {
    mocks.get.mockResolvedValue({
      ...detail(otterFinchSub()),
      id: 'sub1',
      name: 'Language cleanup',
      kind: 'subworkflow',
    });
    renderEditor('/workflows/sub1?job=j0');
    const back = await screen.findByRole('link', { name: 'Back to Smoke' });
    expect(back.getAttribute('href')).toBe('/workflows/wf1?job=j0');
    expect(screen.queryByRole('button', { name: 'Dry run again' })).toBeNull();
    expect(mocks.queue).not.toHaveBeenCalled();
  });
});
